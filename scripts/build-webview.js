'use strict';

const fs = require('node:fs');
const path = require('node:path');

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

function inlineScript(source, moduleName) {
  const moduleAttribute = moduleName ? ` data-ledgerboard-module="${moduleName}"` : '';
  const safeSource = source.replaceAll('</script', '<\\/script');
  return `    <script nonce="${INLINE_NONCE}"${moduleAttribute}>\n${indent(safeSource, 6)}\n    </script>`;
}

// The webview CSP admits only nonce-bearing inline scripts, so a module cannot
// import a sibling by URL. Each dependency-free ES module keeps its own scope
// inside one classic script, and its exports are published together.
const DIAGRAM_MODULES = [
  'diagram-document.mjs',
  'diagram-transaction.mjs',
  'diagram-diff.mjs',
  'diagram-proposal.mjs',
  'diagram-layers.mjs',
  'diagram-model-proposal.mjs',
  'diagram-catalog.mjs',
  'diagram-routing.mjs',
  'diagram-editor-model.mjs',
  'diagram-mermaid.mjs',
  'diagram-gallery-model.mjs',
  'diagram-drive-versions.mjs',
];
const IMPORT_PATTERN = /^import \{([^}]+)\} from '\.\/([\w-]+\.mjs)';\n/gm;
const EXPORT_PATTERN = /^export ((?:async )?function|const|let|class) ([A-Za-z_$][\w$]*)/gm;

function bundleModules(fileNames, globalName) {
  const exportedBy = new Map();
  const bodies = fileNames.map((fileName, position) => {
    const exported = [];
    const body = readSource(fileName)
      .replace(IMPORT_PATTERN, (_, specifiers, from) => {
        const dependency = fileNames.indexOf(from);
        if (dependency < 0 || dependency >= position) {
          throw new Error(`${fileName} imports ${from}, which is not bundled before it.`);
        }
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
    `root.${globalName} = Object.freeze(Object.assign(Object.create(null), ...Object.values(modules)));`,
    `})(window);`,
  ].join('\n');
}

function buildWebviewHtml(_options = {}) {
  const diagramModules = DIAGRAM_MODULES;
  const replacements = new Map([
    ['    <!-- LEDGERBOARD_STYLES -->', inlineStyle(readSource('styles.css'))],
    ['    <!-- LEDGERBOARD_BUILD_INFO -->', inlineScript(readSource('build-info.js'))],
    ['    <!-- LEDGERBOARD_STORAGE -->', inlineScript(readSource('storage-contract.js'))],
    ['    <!-- LEDGERBOARD_MODEL -->', inlineScript(readSource('board-model.js'))],
    ['    <!-- LEDGERBOARD_ONEDRIVE -->', inlineScript(readSource('onedrive-storage.js'), 'onedrive-storage')],
    ['    <!-- LEDGERBOARD_GOOGLE_DRIVE -->', inlineScript(readSource('google-drive-storage.js'), 'google-drive-storage')],
    ['    <!-- LEDGERBOARD_DIAGRAM_DRIVE_AUTH -->', inlineScript(readSource('diagram-drive-auth.js'), 'diagram-drive-auth')],
    ['    <!-- LEDGERBOARD_STANDALONE -->', inlineScript(readSource('standalone.js'))],
    ['    <!-- LEDGERBOARD_MENU_POSITION -->', inlineScript(readSource('context-menu-position.js'))],
    ['    <!-- LEDGERBOARD_DIAGRAM_MODULES -->', inlineScript(bundleModules(diagramModules, 'LedgerBoardDiagram'), 'diagram-modules')],
    ['    <!-- LEDGERBOARD_DIAGRAM_EDITOR -->', inlineScript(readSource('diagram-editor.js'))],
    ['    <!-- LEDGERBOARD_DIAGRAM_GALLERY -->', inlineScript(readSource('diagram-gallery.js'))],
    ['          <!-- LEDGERBOARD_DIAGRAM_DRIVE_PANEL -->', readSource('diagram-drive-panel.html').trimEnd()],
    ['    <!-- LEDGERBOARD_DIAGRAM_DRIVE_UI -->', inlineScript(readSource('diagram-drive-panel.js'), 'diagram-drive-panel')],
    ['    <!-- LEDGERBOARD_DIAGRAM_ONEDRIVE_VERSIONS -->', inlineScript(readSource('diagram-onedrive-versions.js'), 'diagram-onedrive-versions')],
    ['    <!-- LEDGERBOARD_DIAGRAM_ONEDRIVE_TRANSPORT -->', inlineScript(readSource('diagram-onedrive-transport.js'), 'diagram-onedrive-transport')],
    ['    <!-- LEDGERBOARD_DIAGRAM_ONEDRIVE_PANEL -->', inlineScript(readSource('diagram-onedrive-panel.js'), 'diagram-onedrive-panel')],
    ['    <!-- LEDGERBOARD_APP -->', inlineScript(readSource('app.js'))],
  ]);
  let html = readSource('index.html');
  for (const [marker, content] of replacements) {
    if (!html.includes(marker)) {
      throw new Error(`Missing webview build marker: ${marker.trim()}`);
    }
    html = html.replace(marker, content);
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

module.exports = { DIAGRAM_MODULES, INLINE_NONCE, OUTPUT_FILE, bundleModules, buildWebviewHtml, watchWebview, writeWebview };
