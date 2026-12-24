'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { transformSync } = require('esbuild');

const REPOSITORY_ROOT = path.resolve(__dirname, '..');
const SOURCE_ROOT = path.join(REPOSITORY_ROOT, 'src', 'webview');
const OUTPUT_FILE = path.join(REPOSITORY_ROOT, 'media', 'index.html');
const INLINE_NONCE = 'bGVkZ2VyYm9hcmQ';

function readSource(fileName) {
  return fs.readFileSync(path.join(SOURCE_ROOT, fileName), 'utf8').replace(/\r\n/g, '\n');
}

function indent(source, spaces) {
  const prefix = ' '.repeat(spaces);
  return source.trimEnd().split('\n').map((line) => (line ? `${prefix}${line}` : '')).join('\n');
}

function inlineStyle(source) {
  return `    <style nonce="${INLINE_NONCE}">\n${indent(source, 6)}\n    </style>`;
}

function inlineTheme() {
  const fonts = [
    ['__LEDGERBOARD_SCHIBSTED_FONT__', 'SchibstedGrotesk-latin.woff2'],
    ['__LEDGERBOARD_ATKINSON_FONT__', 'AtkinsonHyperlegibleMono-latin.woff2'],
  ];
  let source = readSource('theme.css');
  for (const [marker, file] of fonts) {
    if (!source.includes(marker)) throw new Error(`Missing theme font marker: ${marker}`);
    const bytes = fs.readFileSync(path.join(REPOSITORY_ROOT, 'fonts', file));
    source = source.replace(marker, bytes.toString('base64'));
  }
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

function inlineCritical(fileName, moduleName) {
  let source = readSource(fileName);
  if (['app.js', 'board-model.js', 'diagram-links.js', 'sample.js'].includes(fileName)) {
    // The board is cold-start critical; compact whitespace without renaming its API or changing literals.
    source = transformSync(source, {
      charset: 'utf8',
      legalComments: 'none',
      minifyWhitespace: true,
      minifyIdentifiers: false,
      minifySyntax: false,
    }).code;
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
  'diagram-document.mjs',
  'diagram-codec.mjs',
  'diagram-transaction.mjs',
  'diagram-diff.mjs',
  'diagram-proposal.mjs',
  'diagram-layers.mjs',
  'diagram-packs.mjs',
  'diagram-pack-basic.mjs',
  'diagram-pack-store.mjs',
  'diagram-catalog.mjs',
  'diagram-geometry.mjs',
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
  'diagram-github.mjs',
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
  ['diagram-thumbnails-catalog', ['diagram-catalog.mjs']],
  ['diagram-thumbnails-geometry', ['diagram-geometry.mjs', 'diagram-containers.mjs']],
  ['diagram-thumbnails-routing', ['diagram-routing.mjs']],
  ['diagram-thumbnails-render', ['diagram-render.mjs']],
];
const IMPORT_PATTERN = /^import \{([^}]+)\} from '\.\/([\w-]+\.mjs)';\n/gm;
const JSON_IMPORT_PATTERN = /^import ([A-Za-z_$][\w$]*) from '([^']+\.json)' with \{ type: 'json' \};\n/gm;
const EXPORT_PATTERN = /^export ((?:async )?function|const|let|class) ([A-Za-z_$][\w$]*)/gm;

function bundleModules(fileNames, globalName, prior = [], { thumbnail = false } = {}) {
  const exportedBy = new Map();
  const bodies = fileNames.map((fileName, position) => {
    const exported = [];
    let body = readSource(fileName)
      .replace(JSON_IMPORT_PATTERN, (_, name, from) => `const ${name} = JSON.parse(${JSON.stringify(fs.readFileSync(path.resolve(SOURCE_ROOT, from), 'utf8').replace(/\r\n/g, '\n'))});\n`)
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
  return fileNames.map((fileName) => inlineScript(readSource(fileName), fileName.replace(/\.js$/, ''))).join('\n');
}

function buildWebviewHtml(_options = {}) {
  const thumbnailFiles = THUMBNAIL_MODULES.flatMap(([, files]) => files);
  const diagramModules = DIAGRAM_MODULES.filter((file) => !thumbnailFiles.includes(file));
  const prior = [];
  const thumbnails = THUMBNAIL_MODULES.map(([name, files]) => {
    const script = inlineScript(bundleModules(files, 'LedgerBoardDiagram', prior, { thumbnail: true }), name);
    prior.push(...files);
    return script;
  }).join('\n');
  const replacements = new Map([
    ['    <!-- LEDGERBOARD_THEME -->', inlineTheme()],
    ['    <!-- LEDGERBOARD_ICON -->', inlineIcon()],
    ['    <!-- LEDGERBOARD_STYLES -->', inlineStyle(readSource('styles.css'))],
    ['    <!-- LEDGERBOARD_START_STYLES -->', inlineStyle(readSource('start.css'))],
    ['    <!-- LEDGERBOARD_BOARD_STYLES -->', inlineStyle(readSource('board.css'))],
    ['    <!-- LEDGERBOARD_TICKET_PANEL_STYLES -->', inlineStyle(readSource('ticket-panel.css'))],
    ['    <!-- LEDGERBOARD_PRODUCT_TOUR_STYLES -->', inlineStyle(readSource('product-tour.css'))],
    ['    <!-- LEDGERBOARD_STUDIO_STYLES -->', STUDIO_STYLES.map((fileName) => inlineStyle(readSource(fileName))).join('\n')],
    ['    <!-- LEDGERBOARD_START -->', indent(readSource('start.html'), 4)],
    ['    <!-- LEDGERBOARD_PRODUCT_TOUR -->', `    ${readSource('product-tour.html')}`],
    ['<!-- LEDGERBOARD_FONT_LICENCES -->', fontLicences()],
    ['    <!-- LEDGERBOARD_BUILD_INFO -->', inlineScript(readSource('build-info.js'))],
    ['    <!-- LEDGERBOARD_STORAGE -->', inlineScript(readSource('storage-contract.js'))],
    ['    <!-- LEDGERBOARD_MODEL -->', inlineCritical('board-model.js')],
    ['    <!-- LEDGERBOARD_TICKET_PANEL -->', inlineCritical('ticket-panel.js')],
    ['    <!-- LEDGERBOARD_SAMPLE -->', inlineCritical('sample.js', 'sample')],
    ['    <!-- LEDGERBOARD_SAMPLE_DATA -->', inlineSampleData()],
    ['    <!-- LEDGERBOARD_DIAGRAM_LINKS -->', inlineCritical('diagram-links.js', 'diagram-links')],
    ['    <!-- LEDGERBOARD_ONEDRIVE -->', inlineScript(readSource('onedrive-storage.js'), 'onedrive-storage')],
    ['    <!-- LEDGERBOARD_GOOGLE_DRIVE -->', inlineScript(readSource('google-drive-storage.js'), 'google-drive-storage')],
    ['    <!-- LEDGERBOARD_DIAGRAM_TREE_RULES -->', inlineScript(readSource('diagram-tree-rules.js'), 'diagram-tree-rules')],
    ['    <!-- LEDGERBOARD_DIAGRAM_LOADER -->', inlineScript(readSource('diagram-loader.js'))],
    ['    <!-- LEDGERBOARD_STANDALONE -->', inlineCritical('standalone.js')],
    ['    <!-- LEDGERBOARD_MENU_POSITION -->', inlineScript(readSource('context-menu-position.js'))],
    ['    <!-- LEDGERBOARD_DIAGRAM_DRIVE_AUTH -->', inlineScript(readSource('diagram-drive-auth.js'), 'diagram-drive-auth')],
    ['    <!-- LEDGERBOARD_DIAGRAM_GITHUB_AUTH -->', inlineScript(readSource('diagram-github-auth.js'), 'diagram-github-auth')],
    ['    <!-- LEDGERBOARD_DIAGRAM_THUMBNAILS -->', thumbnails],
    ['    <!-- LEDGERBOARD_DIAGRAM_MODULES -->', inlineScript(bundleModules(diagramModules, 'LedgerBoardDiagram', thumbnailFiles), 'diagram-modules')],
    ['    <!-- LEDGERBOARD_STUDIO_BASE -->', inlineScripts(STUDIO_BASE_SCRIPTS)],
    ['    <!-- LEDGERBOARD_STUDIO_CANVAS -->', inlineScripts(STUDIO_CANVAS_SCRIPTS)],
    ['    <!-- LEDGERBOARD_DIAGRAM_EDITOR -->', inlineScript(readSource('diagram-editor.js'), 'diagram-editor')],
    ['    <!-- LEDGERBOARD_STUDIO_CHROME -->', inlineScripts(STUDIO_CHROME_SCRIPTS)],
    ['    <!-- LEDGERBOARD_DIAGRAM_GALLERY -->', inlineScript(readSource('diagram-gallery.js'), 'diagram-gallery')],
    ['          <!-- LEDGERBOARD_DIAGRAM_DRIVE_PANEL -->', readSource('diagram-drive-panel.html').trimEnd()],
    ['          <!-- LEDGERBOARD_DIAGRAM_GITHUB_PANEL -->', readSource('diagram-github-panel.html').trimEnd()],
    ['    <!-- LEDGERBOARD_DIAGRAM_DRIVE_UI -->', inlineScript(readSource('diagram-drive-panel.js'), 'diagram-drive-panel')],
    ['    <!-- LEDGERBOARD_DIAGRAM_GITHUB_UI -->', inlineScript(readSource('diagram-github-panel.js'), 'diagram-github-panel')],
    ['    <!-- LEDGERBOARD_DIAGRAM_ONEDRIVE_VERSIONS -->', inlineScript(readSource('diagram-onedrive-versions.js'), 'diagram-onedrive-versions')],
    ['    <!-- LEDGERBOARD_DIAGRAM_ONEDRIVE_TRANSPORT -->', inlineScript(readSource('diagram-onedrive-transport.js'), 'diagram-onedrive-transport')],
    ['    <!-- LEDGERBOARD_DIAGRAM_ONEDRIVE_PANEL -->', inlineScript(readSource('diagram-onedrive-panel.js'), 'diagram-onedrive-panel')],
    ['    <!-- LEDGERBOARD_START_SCRIPT -->', inlineCritical('start-screen.js', 'start-screen')],
    ['    <!-- LEDGERBOARD_APP -->', inlineCritical('app.js')],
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

module.exports = { DIAGRAM_MODULES, THUMBNAIL_MODULES, INLINE_NONCE, OUTPUT_FILE, STUDIO_BASE_SCRIPTS, STUDIO_CANVAS_SCRIPTS, STUDIO_CHROME_SCRIPTS, STUDIO_STYLES, bundleModules, buildWebviewHtml, watchWebview, writeWebview };
