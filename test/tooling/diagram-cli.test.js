const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { checkoutDiagram, queueOperations } = require('../fixtures/diagram-fixtures.js');
const { REPOSITORY_ROOT } = require('../helpers/repository.js');

const script = path.join(REPOSITORY_ROOT, 'scripts', 'diagram.js');

function run(...args) {
  const result = spawnSync(process.execPath, [script, ...args], { encoding: 'utf8' });
  assert.ifError(result.error);
  return result;
}

function localFiles(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ledger-diagram-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  return (name, value) => {
    const file = path.join(directory, name);
    fs.writeFileSync(file, value);
    return file;
  };
}

test('npm exposes the offline CLI; validate, diff and propose operate on files with spaces', async t => {
  const create = localFiles(t);
  const original = JSON.stringify(checkoutDiagram(), null, 2);
  const base = create('checkout scene.ledger.json', original);
  const ops = create('queue edits.json', JSON.stringify(queueOperations()));
  const changed = checkoutDiagram();
  changed.pages.p1.objects.a.box[0] = 15;
  const after = create('moved checkout.ledger.json', JSON.stringify(changed));
  const manifest = JSON.parse(fs.readFileSync(path.join(REPOSITORY_ROOT, 'package.json'), 'utf8'));
  assert.equal(manifest.scripts.diagram, 'node scripts/diagram.js');
  const valid = run('validate', base);
  assert.equal(valid.status, 0, valid.stderr);
  assert.match(valid.stdout, /Valid diagram v1: checkout/);
  const diff = run('diff', base, after);
  assert.equal(diff.status, 0, diff.stderr);
  assert.deepEqual(JSON.parse(diff.stdout).topology, []);
  assert.deepEqual(JSON.parse(diff.stdout).movement, [
    { page: 'p1', id: 'a', field: 'box', before: [0, 0, 140, 60], after: [15, 0, 140, 60] },
  ]);
  const proposed = run('propose', base, 'p1', ops);
  assert.equal(proposed.status, 0, proposed.stderr);
  const proposal = JSON.parse(proposed.stdout);
  const { applyProposal } = await import('../../src/webview/diagram-proposal.mjs');
  assert.equal((await applyProposal(checkoutDiagram(), proposal)).document.pages.p1.objects.q.text, 'Queue');
  assert.equal(fs.readFileSync(base, 'utf8'), original);
  assert.equal(fs.readFileSync(ops, 'utf8'), JSON.stringify(queueOperations()));
});

test('CLI fails loudly and emits no partial output or file changes on refusal', t => {
  const create = localFiles(t);
  const original = '{ "version": 42,"new":true }\r\n';
  const unsupported = create('future.ledger.json', original);
  const base = create('base.ledger.json', JSON.stringify(checkoutDiagram()));
  const duplicate = create('duplicates.ledger.json', '{"version":1,"version":2}');
  const invalidEncoding = create('invalid-encoding.ledger.json', Buffer.from([0xff]));
  const oversized = create('oversized.ledger.json', Buffer.alloc(4 * 1024 * 1024 + 1));
  const ops = create('input.json', JSON.stringify([{ op: 'removeObject', id: 'a' }]));
  const bom = create('bom.ledger.json', `\ufeff${JSON.stringify(checkoutDiagram())}`);
  for (const [command, diagnostic] of [
    [['validate', unsupported], /unsupported diagram version 42 \(read-only\)/],
    [['propose', unsupported, 'p1', ops], /unsupported diagram version/],
    [['propose', base, 'p1', ops], /dangling/],
    [['validate', duplicate], /Duplicate JSON key/],
    [['validate', invalidEncoding], /utf-8/i],
    [['validate', bom], /JSON/i],
    [['validate', oversized], /byte limit/],
    [['validate', path.dirname(base)], /regular file|EISDIR/],
    [['validate', `${base}.missing`], /ENOENT/],
    [['apply', base, ops], /Usage:/],
    [['tidy', base], /Usage:/],
    [['model', base], /Usage:/],
    [['validate', base, ops], /Usage:/],
  ]) {
    const result = run(...command);
    assert.equal(result.status, 1, result.stdout);
    assert.match(result.stderr, diagnostic);
    assert.equal(result.stdout, '');
  }
  assert.equal(fs.readFileSync(unsupported, 'utf8'), original);
  assert.equal(fs.readFileSync(base, 'utf8'), JSON.stringify(checkoutDiagram()));
});

test('CLI reads .ledgerdraw files, prints headers and upgrades without overwriting anything', async t => {
  const create = localFiles(t);
  const drawingPath = path.join(REPOSITORY_ROOT, 'docs', 'diagrams', 'checkout.ledgerdraw');
  const legacyPath = path.join(REPOSITORY_ROOT, 'docs', 'diagrams', 'checkout.ledger.json');
  const drawing = fs.readFileSync(drawingPath, 'utf8');
  const legacy = create('legacy checkout.ledger.json', fs.readFileSync(legacyPath, 'utf8'));
  const legacyBytes = fs.readFileSync(legacy, 'utf8');

  const valid = run('validate', drawingPath);
  assert.equal(valid.status, 0, valid.stderr);
  assert.equal(valid.stdout, 'Valid diagram v2: checkout\n');
  const header = { id: 'checkout', title: 'Checkout', tickets: ['AO-002'], version: 2 };
  for (const file of [drawingPath, legacy]) {
    const info = run('info', file);
    assert.equal(info.status, 0, info.stderr);
    assert.deepEqual(JSON.parse(info.stdout), { ...header, version: file === legacy ? 1 : 2 });
  }
  const future = create('future.ledgerdraw', '["ledgerdraw",3,{"id":"next","title":"Next","zz":1}]\n["?"]\n');
  assert.deepEqual(JSON.parse(run('info', future).stdout), { id: 'next', title: 'Next', tickets: [], version: 3 });
  assert.match(run('validate', future).stderr, /unsupported diagram version 3 \(read-only\)/);

  const printed = run('upgrade', legacy);
  assert.equal(printed.status, 0, printed.stderr);
  assert.equal(printed.stdout, drawing);
  assert.equal(run('upgrade', drawingPath).stdout, drawing);
  const output = path.join(path.dirname(legacy), 'upgraded checkout.ledgerdraw');
  const written = run('upgrade', legacy, output);
  assert.equal(written.status, 0, written.stderr);
  assert.equal(fs.readFileSync(output, 'utf8'), drawing);
  for (const target of [output, legacy]) {
    const refused = run('upgrade', legacy, target);
    assert.equal(refused.status, 1);
    assert.match(refused.stderr, /EEXIST/);
    assert.equal(refused.stdout, '');
  }
  assert.equal(fs.readFileSync(output, 'utf8'), drawing);
  assert.equal(fs.readFileSync(legacy, 'utf8'), legacyBytes);

  const moved = create('moved.ledgerdraw', drawing.replace('["s","a","rect",0,', '["s","a","rect",15,'));
  const diff = JSON.parse(run('diff', drawingPath, moved).stdout);
  assert.deepEqual(diff.movement, [
    { page: 'p1', id: 'a', field: 'box', before: [0, 0, 140, 60], after: [15, 0, 140, 60] },
  ]);
  assert.deepEqual(JSON.parse(run('diff', legacy, drawingPath).stdout).metadata, [
    { field: 'version', before: 1, after: 2 },
  ]);
  const ops = create('queue edits.json', JSON.stringify(queueOperations()));
  const proposed = run('propose', drawingPath, 'p1', ops);
  assert.equal(proposed.status, 0, proposed.stderr);
  const { applyProposal } = await import('../../src/webview/diagram-proposal.mjs');
  const { readDiagram } = await import('../../src/webview/diagram-codec.mjs');
  const applied = await applyProposal(readDiagram(drawing).document, JSON.parse(proposed.stdout));
  assert.equal(applied.document.pages.p1.objects.q.text, 'Queue');
  assert.equal(applied.document.version, 2);

  const rendered = run('render', drawingPath);
  assert.equal(rendered.status, 0, rendered.stderr);
  assert.equal(rendered.stdout, run('render', legacy).stdout);
  const committed = path.join(REPOSITORY_ROOT, 'docs', 'diagrams', 'checkout.svg');
  assert.equal(run('check-preview', drawingPath, committed).status, 0);
  const broken = create('broken.ledgerdraw', `${drawing.split('\n')[0]}\n["page","p1","Main",{"zz":1}]\n`);
  assert.match(run('validate', broken).stderr, /^line 2: unknown option "zz"/);
  assert.equal(fs.readFileSync(drawingPath, 'utf8'), drawing);
});

test('CLI renders deterministic SVG and detects missing or stale committed previews without writing inputs', t => {
  const create = localFiles(t);
  const fixture = path.join(REPOSITORY_ROOT, 'docs', 'diagrams', 'checkout.ledger.json');
  const committed = path.join(REPOSITORY_ROOT, 'docs', 'diagrams', 'checkout.svg');
  const generated = run('render', fixture);
  assert.equal(generated.status, 0, generated.stderr);
  assert.match(generated.stdout, /<svg [^>]+viewBox=/);
  assert.equal(run('render', fixture, 'p1').stdout, generated.stdout);
  assert.match(run('render', fixture, 'missing').stderr, /Unknown page/);
  const checked = run('check-preview', fixture, committed);
  assert.equal(checked.status, 0, checked.stderr);
  const stale = create('stale preview.svg', generated.stdout.replace('Checkout', 'Outdated'));
  const refused = run('check-preview', fixture, stale, 'p1');
  assert.equal(refused.status, 1, refused.stdout);
  assert.match(refused.stderr, /stale preview/i);
  const longer = create('long stale preview.svg', `${generated.stdout}\n`);
  assert.match(run('check-preview', fixture, longer).stderr, /stale preview/i);
  assert.match(run('check-preview', fixture, `${stale}.missing`).stderr, /ENOENT/);
  assert.match(fs.readFileSync(stale, 'utf8'), /Outdated/);
});
