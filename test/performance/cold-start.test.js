'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const vm = require('node:vm');
const { buildWebviewHtml } = require('../../scripts/build-webview.js');

function scripts(html) {
  return [...html.matchAll(/<script nonce="[^"]+"(?: data-ledgerboard-module="([^"]+)")?>([\s\S]*?)<\/script>/g)]
    .map((match) => ({ name: match[1] ?? 'inline', source: match[2] }));
}

test('the complete offline webview stays under its file-size budget', () => {
  const bytes = Buffer.byteLength(buildWebviewHtml());
  assert.ok(bytes < 3_100_000, `The offline webview is ${bytes} bytes; budget is 3100000 bytes.`);
});

test('cold board startup compiles only critical scripts and keeps the complete Studio in the offline file', () => {
  const html = buildWebviewHtml();
  const template = html.match(/<template id="ledgerboardDiagramScripts">([\s\S]*?)<\/template>/)?.[1];
  assert.ok(template, 'Diagram scripts must remain in the single offline file but must not execute for a cold board.');
  const deferred = scripts(template);
  assert.ok(deferred.some(({ name }) => name === 'diagram-tree-rules'));
  assert.ok(deferred.some(({ name }) => name === 'diagram-modules'));
  for (const name of ['model', 'packs', 'builtins', 'geometry', 'catalog', 'routing', 'render']) {
    const chunk = deferred.find((entry) => entry.name === `diagram-thumbnails-${name}`);
    assert.ok(chunk, `Pictures must load their ${name} chunk separately.`);
    assert.ok(Buffer.byteLength(chunk.source) < 110_000, `The ${name} picture chunk must stay below 110000 bytes.`);
  }
  assert.ok(deferred.some(({ name }) => name === 'studio-canvas'));
  assert.ok(deferred.some(({ name }) => name === 'diagram-editor'));
  assert.ok(deferred.some(({ name }) => name === 'diagram-gallery'));
  assert.ok(deferred.some(({ name }) => name === 'diagram-drive-auth'));
  assert.ok(deferred.some(({ name }) => name === 'diagram-drive-panel'));
  assert.ok(deferred.some(({ name }) => name === 'diagram-onedrive-panel'));
  assert.ok(deferred.reduce((total, { source }) => total + Buffer.byteLength(source), 0) > 1_000_000);
  const styles = html.match(/<template id="ledgerboardDiagramStyles">([\s\S]*?)<\/template>/)?.[1];
  assert.ok(styles, 'Optional Studio styles must also stay inert until the view opens.');
  assert.equal([...styles.matchAll(/<style nonce="[^"]+">/g)].length, 3);
  assert.ok(Buffer.byteLength(styles) > 100_000);
  const landing = html.match(/<template id="ledgerboardLandingScript">([\s\S]*?)<\/template>/)?.[1];
  assert.ok(landing, 'The site-only landing controller must stay inert for a cold board.');
  assert.ok(scripts(landing).some(({ name }) => name === 'landing'));
  const google = html.match(/<template id="ledgerboardGoogleDriveScript">([\s\S]*?)<\/template>/)?.[1];
  assert.ok(google, 'The optional Google Drive connector must stay inert for a cold board.');
  assert.ok(scripts(google).some(({ name }) => name === 'google-drive-storage'));
  const files = html.match(/<template id="ledgerboardProjectFilesScript">([\s\S]*?)<\/template>/)?.[1];
  assert.ok(files, 'The project file reader must stay inert until a file is picked or dropped.');
  assert.ok(scripts(files).some(({ name }) => name === 'project-files'));
  const critical = scripts(html.replace(template, '').replace(landing, '').replace(google, '').replace(files, ''));
  const bytes = critical.reduce((total, { source }) => total + Buffer.byteLength(source), 0);
  assert.ok(bytes < 750_000, `Cold board scripts are ${bytes} bytes; budget is 750000 bytes.`);
  assert.ok(!critical.some(({ name }) => ['landing', 'google-drive-storage', 'project-files', 'diagram-tree-rules', 'diagram-modules', 'studio-canvas', 'diagram-editor', 'diagram-gallery', 'diagram-drive-auth', 'diagram-drive-panel'].includes(name)));
  assert.ok(critical.some(({ source }) => source.includes('function startKanbanApp')));
  assert.ok(critical.some(({ source }) => source.includes('function initBoardModel')));
  assert.ok(critical.some(({ name }) => name === 'sample'), 'The board preview must not need optional Studio assets.');
  for (const { name, source } of critical) {
    assert.doesNotThrow(() => new vm.Script(source), `${name} must remain valid classic-script JavaScript`);
  }
});

test('the standalone host never starts Google Drive when the page disables it', () => {
  const html = buildWebviewHtml();
  const script = scripts(html).find(({ source }) => source.includes('function initializeStandaloneHost'))?.source;
  assert.ok(script);
  for (const cloud of ['false', 'true']) {
    let started = 0;
    const window = {
      LedgerBoardStorage: {},
      LedgerBoardOneDrive: null,
      LedgerBoardDiagramAssets: { loadGoogleDrive() { started++; } },
      get LedgerBoardGoogleDrive() { throw new Error('reached Google Drive'); },
    };
    assert.throws(() => vm.runInNewContext(script, { window, document: { body: { dataset: { boardCloud: cloud } } } }), /reached Google Drive/);
    assert.equal(started, cloud === 'false' ? 0 : 1);
  }
});

test('landing artwork shares static definitions without delaying cold board parsing', () => {
  const html = buildWebviewHtml();
  const landing = html.slice(html.indexOf('id="startHome"'), html.indexOf('</main>'));
  const definitions = [...landing.matchAll(/<symbol id="(landing-art-[^"]+)"/g)].map((match) => match[1]);
  const references = [...landing.matchAll(/<use href="#(landing-art-[^"]+)"/g)].map((match) => match[1]);
  const svg = [...landing.matchAll(/<svg[^>]*>([\s\S]*?)<\/svg>/g)].reduce((total, match) => total + match[0].length, 0);
  assert.ok(definitions.length > 0);
  assert.equal(new Set(definitions).size, definitions.length);
  assert.ok(references.length > definitions.length);
  assert.ok(references.every((id) => definitions.includes(id)));
  assert.ok(svg < 230_000, `Static landing artwork is ${svg} bytes; budget is 230000 bytes.`);
});

test('finding 50 links in 200 diagrams reads only the headers within 150ms', () => {
  const links = require('../../src/webview/diagram-links.js');
  const files = Array.from({ length: 200 }, (_, index) => {
    const id = `d${index}`;
    const ticket = `AO-${String(index + 1).padStart(3, '0')}`;
    return `["ledgerdraw",2,${JSON.stringify({ id, title: `Diagram ${index}`, tickets: index < 50 ? [ticket] : [] })}]\n${' '.repeat(8192)}`;
  });
  const start = performance.now();
  const found = files.map((source) => links.metadata(source)).filter((file) => file.tickets.length);
  assert.equal(found.length, 50);
  assert.ok(performance.now() - start < 150, 'Cheap board discovery must not parse complete drawing bodies.');
});
