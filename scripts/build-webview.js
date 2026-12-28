'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { transformSync } = require('esbuild');
const { buildLandingDemo } = require('./build-landing-demo.js');

const REPOSITORY_ROOT = path.resolve(__dirname, '..');
const SOURCE_ROOT = path.join(REPOSITORY_ROOT, 'src', 'webview');
const OUTPUT_FILE = path.join(REPOSITORY_ROOT, 'media', 'index.html');
const INLINE_NONCE = 'bGVkZ2VyYm9hcmQ';
const SYNTAX_COMPACT = new Set(['app.js', 'board-model.js', 'entry.js', 'standalone.js', 'ticket-panel.js', 'sample.js', 'context-menu-position.js', 'press.js', 'project-files.js', 'studio-tree.js', 'studio-home.js',
  'storage-contract.js', 'project-storage.js', 'project-onedrive.js', 'onedrive-storage.js', 'google-drive-storage.js',
  'diagram-links.js', 'diagram-loader.js', 'project-github.js', 'build-info.js', 'diagram-editor.js']);
const IDENTIFIER_COMPACT = new Set(['app.js', 'entry.js', 'board-model.js', 'ticket-panel.js', 'sample.js', 'context-menu-position.js', 'press.js', 'project-files.js', 'studio-tree.js', 'studio-home.js', 'storage-contract.js', 'standalone.js',
  'project-storage.js', 'project-onedrive.js', 'onedrive-storage.js', 'google-drive-storage.js',
  'diagram-links.js', 'diagram-loader.js', 'project-github.js', 'build-info.js', 'diagram-editor.js']);
const NAMED_DEBUG_FUNCTIONS = new Map([['app.js', ['hasUnsavedLocalWork']], ['standalone.js', ['resumeProject']]]);

function readSource(fileName) {
  return fs.readFileSync(path.join(SOURCE_ROOT, fileName), 'utf8').replace(/\r\n/g, '\n');
}

function indent(source, spaces) {
  const prefix = ' '.repeat(spaces);
  return source.trimEnd().split('\n').map((line) => (line ? `${prefix}${line}` : '')).join('\n');
}

function inlineStyle(source, compact = false) {
  if (compact) {
    const header = source.match(/^\/\*[\s\S]*?\*\//)?.[0];
    const css = transformSync(source, { loader: 'css', minifyWhitespace: true, minifySyntax: false, legalComments: 'none' }).code;
    source = header ? `${header}\n${css}` : css;
  }
  return `    <style nonce="${INLINE_NONCE}">\n${indent(source, 6)}\n    </style>`;
}

function inlineTheme(mono = false) {
  const marker = mono ? '__LEDGERBOARD_ATKINSON_FONT__' : '__LEDGERBOARD_SCHIBSTED_FONT__';
  const font = mono ? 'AtkinsonHyperlegibleMono-latin.woff2' : 'SchibstedGrotesk-latin.woff2';
  let source = readSource('theme.css');
  const faces = [...source.matchAll(/@font-face\s*\{[^}]*\}/g)].map((match) => match[0]);
  const face = faces.find((value) => value.includes(marker));
  if (!face) throw new Error(`Missing theme font marker: ${marker}`);
  if (mono) source = face;
  else source = source.replace(faces.find((value) => value.includes('__LEDGERBOARD_ATKINSON_FONT__')), '');
  const bytes = fs.readFileSync(path.join(REPOSITORY_ROOT, 'fonts', font));
  source = source.replace(marker, bytes.toString('base64'));
  return inlineStyle(source);
}

function inlineIcon() {
  const svg = fs.readFileSync(path.join(REPOSITORY_ROOT, 'images', 'icon.svg'), 'utf8')
    .trim().replace(/\s*\n\s*/g, ' ');
  return `    <link rel="icon" href="data:image/svg+xml,${encodeURIComponent(svg)}">`;
}

function fontLicences() {
  return [
    ['Schibsted Grotesk', 'SchibstedGrotesk-OFL.txt'],
    ['Atkinson Hyperlegible Mono', 'AtkinsonHyperlegibleMono-OFL.txt'],
  ].map(([name, file]) => {
    const text = fs.readFileSync(path.join(REPOSITORY_ROOT, 'fonts', file), 'utf8')
      .replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
      .replace(/[ \t]+$/gm, (spaces) => spaces.replaceAll(' ', '&#32;').replaceAll('\t', '&#9;'));
    return `<details><summary>${name}</summary><pre>${text}</pre></details>`;
  }).join('\n');
}

function inlineScript(source, moduleName, spaces = 6) {
  const moduleAttribute = moduleName ? ` data-ledgerboard-module="${moduleName}"` : '';
  const safeSource = source.replaceAll('</script', '<\\/script');
  const body = spaces ? indent(safeSource, spaces) : safeSource.trimEnd();
  return `    <script nonce="${INLINE_NONCE}"${moduleAttribute}>\n${body}\n    </script>`;
}

function compact(source, { identifiers = false } = {}) {
  return transformSync(source, { charset: 'utf8', minifyWhitespace: true, minifySyntax: true, minifyIdentifiers: identifiers, legalComments: 'none' }).code;
}

function scriptWrapper(source) {
  let index = 0;
  while (index < source.length) {
    while (index < source.length && /\s/.test(source[index])) index += 1;
    if (source.startsWith('//', index)) {
      index += 2;
      while (index < source.length && !/[\n\r\u2028\u2029]/.test(source[index])) index += 1;
    } else if (source.startsWith('/*', index)) {
      const end = source.indexOf('*/', index + 2);
      if (end < 0) return undefined;
      index = end + 2;
    } else break;
  }
  return source.slice(index).match(/^\(function ([A-Za-z_$][\w$]*)\s*\(/)?.[1];
}

function inlineCritical(fileName, moduleName) {
  let source = readSource(fileName);
  // Keep cold scripts compact without renaming public APIs or changing literals.
  const wrapper = scriptWrapper(source);
  source = transformSync(source, {
    charset: 'utf8',
    legalComments: ['app.js', 'standalone.js'].includes(fileName) ? 'inline' : 'none',
    minifyWhitespace: true,
    minifyIdentifiers: IDENTIFIER_COMPACT.has(fileName),
    minifySyntax: SYNTAX_COMPACT.has(fileName),
  }).code;
  // esbuild drops a named IIFE when it is not recursive; keep the named startup/debugging boundary.
  if (wrapper && SYNTAX_COMPACT.has(fileName)) source = source.replace(/\(function(?:\s+[A-Za-z_$][\w$]*)?\s*\(/, `(function ${wrapper}(`);
  for (const name of NAMED_DEBUG_FUNCTIONS.get(fileName) || []) {
    const marker = `/*! @ledgerboard-name:${name} */`;
    const binding = source.match(new RegExp(`/\\*! @ledgerboard-name:${name} \\*/\\s*(?:async\\s+)?function\\s+([A-Za-z_$][\\w$]*)`))?.[1];
    if (!binding) throw new Error(`Missing compact debugging name: ${fileName} ${name}`);
    source = source.replace(marker, '').replace(new RegExp(`\\b${binding.replaceAll('$', '\\$')}\\b`, 'g'), name);
  }
  return inlineScript(source, moduleName, 0);
}

function inlineSampleData() {
  const source = JSON.stringify(JSON.parse(readSource('sample-data.json'))).replaceAll('</script', '<\\/script');
  return `    <script type="application/json" id="ledgerboardSampleData">${source}</script>`;
}

// The webview CSP admits only nonce-bearing inline scripts, so a module cannot
// import a sibling by URL. Each dependency-free ES module keeps its own scope
// inside one classic script, and its exports are published together.
const DIAGRAM_MODULES = [
  'diagram-keyboard.mjs',
  'diagram-document.mjs',
  'diagram-codec.mjs',
  'diagram-transaction.mjs',
  'diagram-diff.mjs',
  'diagram-proposal.mjs',
  'diagram-layers.mjs',
  'diagram-packs.mjs',
  'diagram-pack-basic.mjs',
  'diagram-icon-store.mjs',
  'diagram-pack-store.mjs',
  'diagram-geometry.mjs',
  'diagram-examples.mjs',
  'diagram-catalog.mjs',
  'diagram-containers.mjs',
  'diagram-routing.mjs',
  'diagram-layout.mjs',
  'diagram-tidy.mjs',
  'diagram-render.mjs',
  'diagram-edits.mjs',
  'diagram-model-proposal.mjs',
  'diagram-editor-model.mjs',
  'diagram-mermaid.mjs',
  'diagram-gallery-model.mjs',
  'diagram-drive-versions.mjs',
  'diagram-studio-store.mjs',
  'diagram-studio-tree.mjs',
  'diagram-inspector-model.mjs',
  'diagram-inspector-library.mjs',
  'diagram-canvas-view.mjs',
  'diagram-canvas-tools.mjs',
  'diagram-canvas-gestures.mjs',
  'diagram-find.mjs',
  'diagram-minimap.mjs',
];
// Studio UI scripts are classic scripts that share the `LedgerBoardStudio`
// namespace; each file is its own nonce-bearing inline script, in this order.
const STUDIO_BASE_SCRIPTS = ['studio-dom.js', 'studio-icons-canvas.js', 'studio-icons-chrome.js', 'studio-ui.js'];
const STUDIO_CANVAS_SCRIPTS = ['studio-store.js', 'studio-canvas.js', 'studio-packs.js', 'studio-library.js'];
const STUDIO_CHROME_SCRIPTS = ['studio-tree.js', 'studio-inspector.js', 'studio-topbar.js', 'studio-pages.js', 'studio-home.js', 'studio-templates.js'];
const STUDIO_STYLES = ['studio.css', 'studio-canvas.css', 'studio-chrome.css'];
const THUMBNAIL_MODULES = [
  ['diagram-thumbnails-model', ['diagram-document.mjs', 'diagram-codec.mjs', 'diagram-transaction.mjs', 'diagram-layers.mjs']],
  ['diagram-thumbnails-packs', ['diagram-packs.mjs']],
  ['diagram-thumbnails-builtins', ['diagram-pack-basic.mjs']],
  ['diagram-thumbnails-geometry', ['diagram-geometry.mjs', 'diagram-examples.mjs', 'diagram-containers.mjs']],
  ['diagram-thumbnails-catalog', ['diagram-catalog.mjs']],
  ['diagram-thumbnails-routing', ['diagram-routing.mjs']],
  ['diagram-thumbnails-render', ['diagram-render.mjs']],
  ['diagram-thumbnails-iconstore', ['diagram-icon-store.mjs']],
  ['diagram-thumbnails-iconsets', ['diagram-icon-sets.mjs']],
];
const IMPORT_PATTERN = /^import \{([^}]+)\} from '\.\/([\w-]+\.mjs)';\n/gm;
const JSON_IMPORT_PATTERN = /^import ([A-Za-z_$][\w$]*) from '([^']+\.json)' with \{ type: 'json' \};\n/gm;
const EXPORT_PATTERN = /^export ((?:async )?function|const|let|class) ([A-Za-z_$][\w$]*)/gm;

function bundleModules(fileNames, globalName, prior = [], { thumbnail = false } = {}) {
  const exportedBy = new Map();
  const bodies = fileNames.map((fileName, position) => {
    const exported = [];
    let body = readSource(fileName)
      .replace(JSON_IMPORT_PATTERN, (_, name, from) => `const ${name} = JSON.parse(${JSON.stringify(JSON.stringify(JSON.parse(fs.readFileSync(path.resolve(SOURCE_ROOT, from), 'utf8'))))});\n`)
      .replace(IMPORT_PATTERN, (_, specifiers, from) => {
        const dependency = fileNames.indexOf(from);
        if (!prior.includes(from) && (dependency < 0 || dependency >= position)) {
          throw new Error(`${fileName} imports ${from}, which is not bundled before it.`);
        }
        if (prior.includes(from)) return `const {${specifiers}} = root.LedgerBoardDiagramModules[${JSON.stringify(from)}];\n`;
        return `const {${specifiers}} = modules[${JSON.stringify(from)}];\n`;
      })
      .replace(EXPORT_PATTERN, (_, keyword, name) => {
        if (exportedBy.has(name)) {
          throw new Error(`${fileName} and ${exportedBy.get(name)} both export ${name}.`);
        }
        exportedBy.set(name, fileName);
        exported.push(name);
        return `${keyword} ${name}`;
      });
    if (thumbnail && fileName === 'diagram-pack-basic.mjs') {
      const registration = 'registerBuiltInShapePacks();';
      if (!body.includes(registration)) throw new Error('The thumbnail pack registration hook is missing.');
      body = body.replace(registration, '');
    }
    if (/^(?:import|export)\b/m.test(body)) {
      throw new Error(`${fileName} uses module syntax the webview bundle does not support.`);
    }
    return `modules[${JSON.stringify(fileName)}] = (() => {\n${body.trimEnd()}\nreturn Object.freeze({ ${exported.join(', ')} });\n})();`;
  });
  return [
    `(function loadDiagramModules(root) {`,
    `"use strict";`,
    `const modules = Object.create(null);`,
    ...bodies,
    `root.LedgerBoardDiagramModules = Object.assign(root.LedgerBoardDiagramModules ?? Object.create(null), modules);`,
    `root.${globalName} = Object.freeze(Object.assign(Object.create(null), root.${globalName} ?? {}, ...Object.values(modules)));`,
    `})(window);`,
  ].join('\n');
}

function inlineScripts(fileNames) {
  return fileNames.map((fileName) => inlineCritical(fileName, fileName.replace(/\.js$/, ''))).join('\n');
}

function buildWebviewHtml(_options = {}) {
  const thumbnailFiles = THUMBNAIL_MODULES.flatMap(([, files]) => files);
  const diagramModules = DIAGRAM_MODULES.filter((file) => !thumbnailFiles.includes(file) && file !== 'diagram-keyboard.mjs');
  const landing = Object.entries(buildLandingDemo()).reduce((html, [name, content]) =>
    html.replace(`<!-- LEDGERBOARD_LANDING_${name} -->`, () => content), readSource('landing.html'))
    .replace('<!-- LEDGERBOARD_MONO -->', () => inlineTheme(true));
  // Keep the deferred Studio compact without renaming its shared exports.
  const diagramBundle = transformSync(bundleModules(diagramModules, 'LedgerBoardDiagram', [...thumbnailFiles, 'diagram-keyboard.mjs']), {
    charset: 'utf8', minifyWhitespace: true, legalComments: 'inline',
  }).code;
  const prior = [];
  const thumbnails = THUMBNAIL_MODULES.map(([name, files]) => {
    const script = inlineScript(compact(bundleModules(files, 'LedgerBoardDiagram', prior, { thumbnail: true })), name, 0);
    prior.push(...files);
    return script;
  }).join('\n');
  const replacements = new Map([
    ['    <!-- LEDGERBOARD_THEME -->', inlineTheme()],
    ['    <!-- LEDGERBOARD_ICON -->', inlineIcon()],
    ['    <!-- LEDGERBOARD_ENTRY_STYLES -->', inlineStyle(readSource('entry.css'))],
    ['    <!-- LEDGERBOARD_STYLES -->', inlineStyle(readSource('styles.css'), true)],
    ['    <!-- LEDGERBOARD_LANDING_STYLES -->', inlineStyle(readSource('landing.css'), true)],
    ['    <!-- LEDGERBOARD_BOARD_STYLES -->', inlineStyle(readSource('board.css'), true)],
    ['    <!-- LEDGERBOARD_TICKET_PANEL_STYLES -->', inlineStyle(readSource('ticket-panel.css'), true)],
    ['    <!-- LEDGERBOARD_STUDIO_STYLES -->', STUDIO_STYLES.map((fileName) => inlineStyle(readSource(fileName))).join('\n')],
    ['    <!-- LEDGERBOARD_LANDING -->', indent(landing, 4)],
    ['<!-- LEDGERBOARD_FONT_LICENCES -->', fontLicences()],
    ['    <!-- LEDGERBOARD_KEYBOARD -->', inlineScript(compact(bundleModules(['diagram-keyboard.mjs'], 'LedgerBoardKeyboard'), { identifiers: true }), 'diagram-keyboard', 0)],
    ['    <!-- LEDGERBOARD_ENTRY -->', inlineCritical('entry.js')],
    ['    <!-- LEDGERBOARD_BUILD_INFO -->', inlineCritical('build-info.js')],
    ['    <!-- LEDGERBOARD_STORAGE -->', inlineCritical('storage-contract.js')],
    ['    <!-- LEDGERBOARD_MODEL -->', inlineCritical('board-model.js')],
    ['    <!-- LEDGERBOARD_TICKET_PANEL -->', inlineCritical('ticket-panel.js')],
    ['    <!-- LEDGERBOARD_SAMPLE -->', inlineCritical('sample.js', 'sample')],
    ['    <!-- LEDGERBOARD_SAMPLE_DATA -->', inlineSampleData()],
    ['    <!-- LEDGERBOARD_DIAGRAM_LINKS -->', inlineCritical('diagram-links.js', 'diagram-links')],
    ['    <!-- LEDGERBOARD_ONEDRIVE -->', inlineCritical('onedrive-storage.js', 'onedrive-storage')],
    ['    <!-- LEDGERBOARD_PROJECT_STORAGE -->', inlineCritical('project-storage.js', 'project-storage')],
    ['    <!-- LEDGERBOARD_PROJECT_ONEDRIVE -->', inlineCritical('project-onedrive.js', 'project-onedrive')],
    ['    <!-- LEDGERBOARD_PROJECT_GITHUB -->', inlineCritical('project-github.js', 'project-github')],
    ['    <!-- LEDGERBOARD_GOOGLE_DRIVE -->', inlineCritical('google-drive-storage.js', 'google-drive-storage')],
    ['    <!-- LEDGERBOARD_PROJECT_FILES -->', inlineCritical('project-files.js', 'project-files')],
    ['    <!-- LEDGERBOARD_DIAGRAM_TREE_RULES -->', inlineScript(compact(readSource('diagram-tree-rules.js')), 'diagram-tree-rules', 0)],
    ['    <!-- LEDGERBOARD_DIAGRAM_LOADER -->', inlineCritical('diagram-loader.js')],
    ['    <!-- LEDGERBOARD_STANDALONE -->', inlineCritical('standalone.js')],
    ['    <!-- LEDGERBOARD_MENU_POSITION -->', inlineCritical('context-menu-position.js')],
    ['    <!-- LEDGERBOARD_PRESS -->', inlineCritical('press.js')],
    ['    <!-- LEDGERBOARD_DIAGRAM_DRIVE_AUTH -->', inlineScript(readSource('diagram-drive-auth.js'), 'diagram-drive-auth')],
    ['    <!-- LEDGERBOARD_DIAGRAM_GITHUB_AUTH -->', inlineScript(readSource('diagram-github-auth.js'), 'diagram-github-auth')],
    ['    <!-- LEDGERBOARD_DIAGRAM_THUMBNAILS -->', thumbnails],
    ['    <!-- LEDGERBOARD_DIAGRAM_MODULES -->', inlineScript(diagramBundle, 'diagram-modules')],
    ['    <!-- LEDGERBOARD_STUDIO_BASE -->', inlineScripts(STUDIO_BASE_SCRIPTS)],
    ['    <!-- LEDGERBOARD_STUDIO_CANVAS -->', inlineScripts(STUDIO_CANVAS_SCRIPTS)],
    ['    <!-- LEDGERBOARD_DIAGRAM_EDITOR -->', inlineCritical('diagram-editor.js', 'diagram-editor')],
    ['    <!-- LEDGERBOARD_STUDIO_CHROME -->', inlineScripts(STUDIO_CHROME_SCRIPTS)],
    ['    <!-- LEDGERBOARD_DIAGRAM_GALLERY -->', inlineCritical('diagram-gallery.js', 'diagram-gallery')],
    ['          <!-- LEDGERBOARD_DIAGRAM_DRIVE_PANEL -->', readSource('diagram-drive-panel.html').trimEnd()],
    ['    <!-- LEDGERBOARD_DIAGRAM_DRIVE_UI -->', inlineCritical('diagram-drive-panel.js', 'diagram-drive-panel')],
    ['    <!-- LEDGERBOARD_DIAGRAM_ONEDRIVE_VERSIONS -->', inlineCritical('diagram-onedrive-versions.js', 'diagram-onedrive-versions')],
    ['    <!-- LEDGERBOARD_DIAGRAM_ONEDRIVE_TRANSPORT -->', inlineCritical('diagram-onedrive-transport.js', 'diagram-onedrive-transport')],
    ['    <!-- LEDGERBOARD_DIAGRAM_ONEDRIVE_PANEL -->', inlineCritical('diagram-onedrive-panel.js', 'diagram-onedrive-panel')],
    ['    <!-- LEDGERBOARD_LANDING_DEMO -->', inlineCritical('landing-demo.js', 'landing-demo')],
    ['    <!-- LEDGERBOARD_LANDING_SCRIPT -->', inlineCritical('landing.js', 'landing')],
    ['    <!-- LEDGERBOARD_APP -->', inlineCritical('app.js', 'app')],
  ]);
  let html = readSource('index.html');
  for (const [marker, content] of replacements) {
    if (!html.includes(marker)) {
      throw new Error(`Missing webview build marker: ${marker.trim()}`);
    }
    html = html.replaceAll(marker, () => content);
  }
  return `${html.trimEnd()}\n`;
}

function writeWebview() {
  fs.mkdirSync(path.dirname(OUTPUT_FILE), { recursive: true });
  fs.writeFileSync(OUTPUT_FILE, buildWebviewHtml(), 'utf8');
}

function watchWebview() {
  writeWebview();
  let timer;
  fs.watch(SOURCE_ROOT, () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      try {
        writeWebview();
        console.log('[watch] rebuilt media/index.html');
      } catch (error) {
        console.error(error);
      }
    }, 50);
  });
}

if (require.main === module) {
  if (process.argv.includes('--watch')) {
    watchWebview();
  } else {
    writeWebview();
  }
}

module.exports = { DIAGRAM_MODULES, THUMBNAIL_MODULES, INLINE_NONCE, OUTPUT_FILE, STUDIO_BASE_SCRIPTS, STUDIO_CANVAS_SCRIPTS, STUDIO_CHROME_SCRIPTS, STUDIO_STYLES, bundleModules, buildWebviewHtml, scriptWrapper, watchWebview, writeWebview };
