const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { largeDrawing } = require('../fixtures/diagram-fixtures.js');

const gitVersion = spawnSync('git', ['--version'], { encoding: 'utf8' });
const skip = gitVersion.error || gitVersion.status !== 0 ? 'git is not installed, so a three-way merge cannot run' : false;
const codec = import('../../src/webview/diagram-codec.mjs');

// A small drawing with one group, so that both branches can also change group membership.
function baseDrawing() {
  const drawing = largeDrawing(40);
  const page = drawing.pages.p1;
  page.objects.grp = { kind: 'group', members: ['n20'] };
  page.order.unshift('grp');
  return drawing;
}

function edit(drawing, change) {
  const copy = structuredClone(drawing);
  change(copy.pages.p1.objects);
  return copy;
}

async function merge(t, base, ours, theirs) {
  const { encodeDiagram } = await codec;
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ledgerdraw-merge-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const files = Object.entries({ ours, base, theirs }).map(([name, drawing]) => {
    const file = path.join(directory, `${name}.ledgerdraw`);
    fs.writeFileSync(file, encodeDiagram(drawing));
    return file;
  });
  const result = spawnSync('git', ['merge-file', '-p', '-L', 'ours', '-L', 'base', '-L', 'theirs', ...files],
    { encoding: 'utf8' });
  assert.ifError(result.error);
  assert.ok(result.status >= 0, result.stderr);
  return { text: result.stdout, conflicts: result.status };
}

test('branches that edit, regroup and add different objects merge cleanly into a valid drawing', { skip }, async t => {
  const { decodeDiagram, encodeDiagram } = await codec;
  const base = baseDrawing();
  const ours = edit(base, (objects) => {
    objects.n3.box = [500, 40, 140, 60];
    objects.grp.members.push('n5');
  });
  const theirs = edit(base, (objects) => {
    objects.n30.text = 'Renamed';
    objects.n30.style = { fill: '#fff3bf' };
    objects.grp.members.push('n35');
  });
  const { text, conflicts } = await merge(t, base, ours, theirs);
  assert.equal(conflicts, 0, text);
  const merged = decodeDiagram(text).pages.p1.objects;
  assert.deepEqual(merged.n3.box, [500, 40, 140, 60]);
  assert.deepEqual([merged.n30.text, merged.n30.style], ['Renamed', { fill: '#fff3bf' }]);
  assert.deepEqual(merged.grp.members, ['n5', 'n20', 'n35']);
  assert.equal(encodeDiagram(decodeDiagram(text)), text, 'A clean merge of canonical files stays canonical');
});

test('branches that edit the same object conflict on that object line alone', { skip }, async t => {
  const { encodeDiagram } = await codec;
  const base = baseDrawing();
  const ours = edit(base, (objects) => { objects.n12.box = [0, 300, 140, 60]; });
  const theirs = edit(base, (objects) => { objects.n12.text = 'Theirs'; });
  const { text, conflicts } = await merge(t, base, ours, theirs);
  assert.equal(conflicts, 1);
  const line = (drawing) => encodeDiagram(drawing).split('\n').find((entry) => entry.startsWith('["s","n12",'));
  const expected = encodeDiagram(base).replace(line(base),
    `<<<<<<< ours\n${line(ours)}\n=======\n${line(theirs)}\n>>>>>>> theirs`);
  assert.equal(text, expected);
});
