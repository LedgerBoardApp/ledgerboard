'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const test = require('node:test');

const { repositoryPath } = require('../helpers/repository.js');
const { buildWebviewHtml } = require('../../scripts/build-webview.js');
const { inspectRepository, inspectStyles } = require('../../scripts/theme-policy.js');

const MARK_ARTWORK = '<rect x=".5" y=".5" width="37" height="37" rx="9" fill="#1b202a" stroke="#ffffff30"/><path fill="#ff6645" d="M1.1 31h35.8c-1 4.1-4 6.5-9 6.5H10c-4.6 0-7.8-2.3-8.9-6.5Z"/><path d="M10.5 9.5v11M19 9.5v16M27.5 9.5V17" stroke="#fff" stroke-width="5" stroke-linecap="round"/>';
const compactMarkup = (markup) => markup.replace(/>\s+</g, '><');

test('component styles use the shared theme instead of literal colours or font stacks', () => {
  assert.deepEqual(inspectRepository(), []);
});

test('component transitions share the approved easing and motion range', () => {
  for (const file of ['styles.css', 'board.css', 'landing.css', 'studio.css', 'studio-chrome.css']) {
    const css = fs.readFileSync(repositoryPath('src', 'webview', file), 'utf8');
    for (const [, transition] of css.matchAll(/transition:\s*([^;{}]+)/g)) {
      if (transition.includes('none')) continue;
      assert.doesNotMatch(transition, /\d+(?:ms|s)\b/, `${file}: ${transition}`);
      assert.match(transition, /var\(--ease\)/, `${file}: ${transition}`);
    }
  }
});

test('the theme guard rejects stray colours and font stacks, including fallbacks', () => {
  const findings = inspectStyles('component.css', `
    .control { color: #abc; --surface: rgb(1 2 3 / 20%); border: 1px solid red; }
    .field { font-family: Arial, sans-serif; font: 600 15px/1.4 "Atkinson Mono", monospace; }
    .fallback { color: var(--ink, white); font-family: var(--font), sans-serif; }
  `);
  assert.equal(findings.length, 7);
  assert.match(findings.join('\n'), /literal colour #abc/);
  assert.match(findings.join('\n'), /literal colour rgb\(1 2 3 \/ 20%\)/);
  assert.match(findings.join('\n'), /literal colour white/);
  assert.match(findings.join('\n'), /literal font family Arial, sans-serif/);
});

test('the theme guard explains its narrow exceptions', () => {
  assert.deepEqual(inspectStyles('component.css', `
    .control { color: currentColor; background: transparent; }
    @media (forced-colors: active) {
      .control { border-color: CanvasText; outline: 2px solid Highlight; }
    }
    .field { color: var(--ink); font: 600 15px/1.4 var(--font); font-family: inherit; }
    .mono { font-family: var(--mono); }
    .print-title { font: 600 12pt var(--print-font); }
    .art { cursor: url("data:image/svg+xml,<svg fill='#fff' color='red'> </svg>"), auto; }
    .studio-lib-svg [fill="#fffffe"] { fill: var(--surface); }
  `), []);
});

test('the theme guard limits system colours to forced-colours blocks', () => {
  assert.deepEqual(inspectStyles('component.css', `
    .control { color: CanvasText; border-color: Highlight; }
    @media (forced-colors: active) {
      @media (max-width: 720px) { .control { color: CanvasText; } }
    }
    .control { background: Canvas; }
  `), [
    'component.css:2: literal colour CanvasText in color; use a token from theme.css',
    'component.css:2: literal colour Highlight in border-color; use a token from theme.css',
    'component.css:6: literal colour Canvas in background; use a token from theme.css',
  ]);
});

test('the theme guard recognizes font families in responsive and fallback shorthands', () => {
  assert.deepEqual(inspectStyles('component.css', `
    .field { font: clamp(13px, 1vw, 15px)/1.75 var(--mono); }
    .invalid { font: clamp(13px, 1vw, 15px)/1.75 "Courier New", monospace; }
  `), ['component.css:3: literal font family clamp(13px, 1vw, 15px)/1.75 "Courier New", monospace; use var(--font), var(--mono), or inherit']);
});

test('the theme precedes every stylesheet and embeds both licensed fonts without a network source', () => {
  const html = buildWebviewHtml();
  const fonts = [
    ['Schibsted', 'SchibstedGrotesk-latin.woff2', '3cc1fa66f23e26ff2c16d62b0f0e52824600aa60fe8546cc059bbbdd1ccdba47', '6ceeadf6be8e1fd7687011c7fa38ed0edd1abe967a0b73d97caec183552e823d'],
    ['Atkinson Mono', 'AtkinsonHyperlegibleMono-latin.woff2', '42653f0e1ae1a3d41f742afb1b8d9da20939217fe60fe7d9230a3d19276fae49', '5ce8b1698d1ded7dff2178c1a3ad159470085a58ea239e8b2cb88f4fb4a6f646'],
  ];
  const style = [...html.matchAll(/<style nonce="[^"]+">([\s\S]*?)<\/style>/g)][0][1];
  const styles = [...html.matchAll(/<style nonce="[^"]+">([\s\S]*?)<\/style>/g)].map((match) => match[1]);
  const mono = styles.find((value) => value.includes('font-family: "Atkinson Mono"'));
  assert.match(style, /--bg: #fff;/);
  assert.ok(style.indexOf('--bg: #fff;') < style.indexOf('--paper: var(--bg)'));
  assert.ok(html.indexOf('<style nonce=') < html.indexOf('/* Source styles'));
  assert.match(html, /font-src data:; img-src data:; object-src 'none'/);
  for (const [family, file, hash, original] of fonts) {
    const bytes = fs.readFileSync(repositoryPath('fonts', file));
    assert.equal(require('node:crypto').createHash('sha256').update(bytes).digest('hex'), hash);
    assert.ok(fs.readFileSync(repositoryPath('fonts', 'README.md'), 'utf8').includes(original));
    const fontStyle = styles.find((value) => value.includes(`font-family: "${family}"`));
    assert.ok(fontStyle.includes(`url("data:font/woff2;base64,${bytes.toString('base64')}")`));
    assert.match(fontStyle, /font-display: block;/);
  }
  assert.ok(html.indexOf(mono) > html.indexOf('id="startWelcome"'));
  assert.ok(html.indexOf(mono) > html.indexOf('id="landingOpenMenuButton"'));
  assert.ok(html.indexOf(mono) < html.indexOf('id="landingStage"'));
  assert.ok(html.indexOf('window.LedgerBoardEntry?.fonts();') > html.indexOf(mono));
  assert.ok(html.indexOf('window.LedgerBoardEntry?.fonts();') < html.indexOf('id="landingStage"'));
  assert.doesNotMatch(style, /https?:\/\/|__LEDGERBOARD_(?:SCHIBSTED|ATKINSON)_FONT__/);
  assert.match(html, /SIL OPEN FONT LICENSE Version 1\.1/);
  assert.match(html, /Atkinson Hyperlegible Mono/);
  assert.match(html, /Schibsted Grotesk/);
  assert.equal((html.match(/class="font-licences(?: site-wrap)?"/g) || []).length, 2);
  for (const [name, file] of [['Schibsted Grotesk', 'SchibstedGrotesk-OFL.txt'], ['Atkinson Hyperlegible Mono', 'AtkinsonHyperlegibleMono-OFL.txt']]) {
    const source = fs.readFileSync(repositoryPath('fonts', file), 'utf8');
    const embedded = html.match(new RegExp(`<summary>${name}</summary><pre>([\\s\\S]*?)</pre>`))?.[1];
    assert.ok(embedded);
    assert.doesNotMatch(embedded, /[ \t]+$/m);
    assert.equal(embedded.replaceAll('&#32;', ' ').replaceAll('&#9;', '\t').replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&amp;', '&'), source);
  }
  const icon = html.match(/<link rel="icon" href="data:image\/svg\+xml,([^"]+)"/)?.[1];
  assert.ok(icon);
  const svg = decodeURIComponent(icon);
  assert.match(svg, /<title>LedgerBoard<\/title>/);
  assert.equal(compactMarkup(svg), `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 38 38"><title>LedgerBoard</title>${MARK_ARTWORK}</svg>`);
  assert.doesNotMatch(svg, /<(?:text|tspan|image|use|g)\b/);
  assert.equal(svg, fs.readFileSync(repositoryPath('images', 'icon.svg'), 'utf8').trim().replace(/\s*\n\s*/g, ' '));
  const brand = html.match(/<symbol id="start-brand" viewBox="0 0 38 38">([\s\S]*?)<\/symbol>/)?.[1];
  assert.equal(compactMarkup(brand), MARK_ARTWORK);
  const topbar = html.match(/<div class="brand-mark" aria-hidden="true">([\s\S]*?)<\/div>/)?.[1];
  assert.equal(compactMarkup(topbar), '<svg viewBox="0 0 38 38" aria-hidden="true"><use href="#start-brand"/></svg>');
  for (const [path, size] of [[['images', 'icon.png'], 256], [['.github', 'pages', 'icon-192.png'], 192], [['.github', 'pages', 'icon-512.png'], 512]]) {
    const png = fs.readFileSync(repositoryPath(...path));
    assert.equal(png.readUInt32BE(16), size);
    assert.equal(png.readUInt32BE(20), size);
  }
});
