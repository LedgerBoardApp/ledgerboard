'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { File } = require('node:buffer');
const project = require('../../src/webview/project-files.js');
const model = require('../../src/webview/board-model.js');
const fixtures = require('../fixtures/board-fixtures.js');
const { makeZip } = require('../fixtures/project-files.js');

const bundle = model.createDraftBundle({ timeZone: 'UTC' });
const board = () => ({ 'BOARD.md': bundle.boardSource, 'KANBAN-CONFIG.md': fixtures.CURRENT_CONFIG, 'KANBAN-HISTORY.md': fixtures.HISTORY });
const drawing = '["ledgerdraw",2,{"id":"d1","title":"First","tickets":[] }]\n["page","p1","Page 1"]\n';
const file = (name, source, path = '') => Object.assign(new File([source], name), path ? { webkitRelativePath: path } : {});
const zip = (entries, options, name = 'copy.zip') => file(name, makeZip(entries, options));

test('global icon imports share a single announcement and invalidate pictures after adding', async () => {
  const previous = globalThis.LedgerBoardDiagramAssets;
  const calls = [];
  globalThis.LedgerBoardDiagramAssets = { loadIconSets: () => ({
    createIconDeviceStore: options => { calls.push(options); return 'device'; },
    addIconSets: async ({ inputs, device, progress }) => {
      assert.deepEqual(inputs, ['input']); assert.equal(device, 'device');
      progress({ current: 0, total: 2 }); progress({ current: 1, total: 2 });
      return [{ provider: 'azure', count: 1, skipped: 9 }];
    },
    iconMessage: item => `${item.count} ${item.provider}. ${item.skipped} skipped.`,
  }) };
  try {
    const messages = [];
    const request = () => {};
    await project.importIcons(['input'], { request, invalidatePictures: () => calls.push('pictures') }, true,
      { store: { emit: event => calls.push(event) }, shareIcons: () => calls.push('share') }, (...args) => messages.push(args));
    assert.deepEqual(messages, [['Reading icons: 0 of 2…'], ['1 azure. 9 skipped.', 'success']]);
    assert.deepEqual(calls, [{ request, standalone: true }, 'pictures', 'packs', 'share']);
  } finally { globalThis.LedgerBoardDiagramAssets = previous; }
});

test('classifies diagrams by their contents and recognizes multiple picked diagrams', async () => {
  const first = file('drawing.txt', drawing);
  const second = file('different.json', JSON.stringify({ version: 1, id: 'other', title: 'Other', tickets: [], pages: { page: { name: 'Page', objects: {}, order: [] } }, pageOrder: ['page'] }));
  assert.deepEqual(await project.classify([first, second]), { kind: 'diagrams', files: [
    { name: 'drawing.txt', source: drawing }, { name: 'different.json', source: await second.text() },
  ] });
  assert.deepEqual(await project.classify([file('not.ledgerdraw', 'a note'), file('other.json', '{"hello":1}')]),
    { kind: 'other', message: project.OTHER });
  assert.deepEqual(await project.classify([file('other.json', '{"version":1,"id":"thing","pages":{"page":{}}}')]),
    { kind: 'other', message: project.OTHER });
  assert.deepEqual(await project.classify([file('not.ledgerdraw', '["ledgerdraw",not a drawing]')]),
    { kind: 'other', message: project.OTHER });
  assert.deepEqual(await project.classify([file('diagram.zip', drawing)]), { kind: 'diagrams', files: [{ name: 'diagram.zip', source: drawing }] });
  assert.deepEqual(await project.classify([file('binary', Buffer.from([0xff, 0xfe, 0xfd]))]),
    { kind: 'other', message: project.OTHER });
});

test('collects project files with their folder and ignores unrelated files', async () => {
  const files = Object.entries(board()).map(([name, source]) => file(name, source, `Project/${name}`));
  files.push(file('Flow.ledgerdraw', drawing, 'Project/diagrams/Flows/Flow.ledgerdraw'));
  files.push(file('private.txt', 'not copied', 'Project/private.txt'));
  files.folders = ['Project/diagrams/Empty', 'Project/other'];
  const result = await project.classify(files);
  assert.equal(result.kind, 'project');
  assert.equal(result.name, 'Project');
  assert.deepEqual([...result.files.keys()], [...project.BOARD, 'diagrams/Flows/Flow.ledgerdraw']);
  assert.deepEqual(result.folders, ['diagrams', 'diagrams/Empty', 'diagrams/Flows']);
  assert.equal(result.files.get('diagrams/Flows/Flow.ledgerdraw'), drawing);
});

test('collects dropped folder batches and gives managed diagrams a valid filename', async () => {
  const folder = (name, batches) => ({
    name, isDirectory: true, createReader() {
      let index = 0;
      return { readEntries(done) { done(batches[index++] || []); } };
    },
  });
  const entry = (name, source) => ({ name, isFile: true, file(done) { done(file(name, source)); } });
  const root = folder('Project', [[entry('BOARD.md', bundle.boardSource)], [folder('diagrams', [[entry('Flow.ledgerdraw', drawing)], [folder('Empty', [[]])]])], []]);
  const result = await project.dropped({ items: [{ entry: root }] });
  assert.deepEqual(result.map((item) => item.webkitRelativePath), ['Project/BOARD.md', 'Project/diagrams/Flow.ledgerdraw']);
  assert.deepEqual(result.folders, ['Project', 'Project/diagrams', 'Project/diagrams/Empty']);
  assert.equal(project.diagramName({ name: 'A:B.txt', source: drawing }), 'A-B.ledgerdraw');
  assert.equal(project.diagramName({ name: 'Flow.ledgerdraw', source: drawing }), 'Flow.ledgerdraw');
});

test('finds the ticket under a file drop without treating a sample or a plain page as a ticket', () => {
  const card = { dataset: { cardId: 'AO-001' }, matches: () => true };
  const report = { dataset: { overviewCardId: 'AO-002' } };
  const panel = {};
  const target = (value) => ({ closest: (selector) => selector.includes('.kanban-card') ? value.card : selector.includes('[data-analytics-card-id]') ? value.report : value.panel });
  assert.deepEqual(project.dropTarget({ target: target({ card }) }, false, false, null), { ticket: 'AO-001', node: card });
  assert.deepEqual(project.dropTarget({ target: target({ report }) }, false, false, null), { ticket: 'AO-002', node: report });
  assert.deepEqual(project.dropTarget({ target: target({ panel }) }, false, true, 'AO-003'), { ticket: 'AO-003', node: panel });
  assert.deepEqual(project.dropTarget({ target: target({ card }) }, true, false, null), {});
  assert.deepEqual(project.dropTarget({ target: target({}) }, false, false, null), {});
});

test('opens stored and deflated copies, with a single folder and macOS metadata beside it', async () => {
  for (const method of [0, 8]) {
    const entries = Object.entries(board()).map(([name, source]) => ({ name: `Project/${name}`, source, method }));
    entries.push({ name: 'Project/diagrams/Flow.ledgerdraw', source: drawing, method });
    entries.push({ name: 'Project/diagrams/packs/Services.ledgerpack.json', source: '{"pack":true}', method });
    entries.push({ name: 'Project/diagrams/Empty/', source: '' });
    entries.push({ name: '__MACOSX/._Project', source: 'ignore' }, { name: 'Project/.DS_Store', source: 'ignore' },
      { name: 'Project/other.bin', source: Buffer.from([255, 0]), method: 99 });
    const result = await project.classify([zip(entries, {}, 'not-an-ending.bin')]);
    assert.equal(result.kind, 'project');
    assert.equal(result.name, 'Project');
    assert.deepEqual([...result.files.keys()], [...project.BOARD, 'diagrams/Flow.ledgerdraw', 'diagrams/packs/Services.ledgerpack.json']);
    assert.deepEqual(result.folders, ['diagrams', 'diagrams/Empty', 'diagrams/packs']);
  }
});

test('rejects an archive without a board, and reports a damaged, encrypted or excessive archive in one sentence', async () => {
  const entry = { name: 'BOARD.md', source: bundle.boardSource };
  await assert.rejects(project.classify([zip([{ name: 'readme.txt', source: 'hello' }])]), { message: 'This ZIP copy has no BOARD.md.' });
  await assert.rejects(project.classify([zip([entry], { flags: 1 })]), { message: 'This ZIP copy is encrypted.' });
  await assert.rejects(project.classify([zip([{ ...entry, checksum: 1 }])]), { message: 'This ZIP copy could not be opened.' });
  const film = { name: 'repo/film.bin', source: '', size: project.MAX_TOTAL + 1, method: 99, flags: 1 };
  assert.equal((await project.classify([zip([...Object.entries(board()).map(([name, source]) => ({ name: `repo/${name}`, source })), film])])).kind, 'project');
  await assert.rejects(project.classify([zip([{ name: 'BOARD.md', source: '', size: project.MAX_TOTAL + 1 }])]), { message: 'This ZIP copy is too large.' });
  await assert.rejects(project.classify([zip([{ ...entry, method: 8, size: 100 }])]), { message: 'This ZIP copy could not be opened.' });
  assert.deepEqual(await project.classify([file('copy.zip', 'not a ZIP')]), { kind: 'other', message: 'This ZIP copy could not be opened.' });
});

test('reads unflagged macOS UTF-8 and Windows CP437 names, normalizes them, and keeps a repository-sized entry list', async () => {
  const entries = Object.entries(board()).map(([name, source]) => ({ name: `repo/${name}`, source }));
  entries.push({ name: Buffer.from('repo/diagrams/U\u0308ber.ledgerdraw'), source: drawing, flags: 0 });
  entries.push({ name: Buffer.from('repo/diagrams/Caf\x82.ledgerdraw', 'latin1'), source: drawing, flags: 0 });
  for (let index = 0; index < 10001; index++) entries.push({ name: `repo/other/${index}.bin`, source: '' });
  const result = await project.classify([zip(entries)]);
  assert.equal(result.kind, 'project');
  assert.ok(result.files.has('diagrams/Über.ledgerdraw'));
  assert.ok(result.files.has('diagrams/Café.ledgerdraw'));
  assert.equal(result.files.size, 5);
});

test('reports invalid UTF-8 in an archive project file with the same sentence as a picked file', async () => {
  const entries = Object.entries(board()).map(([name, source]) => ({ name, source }));
  entries[0].source = Buffer.from([0xff]);
  await assert.rejects(project.classify([zip(entries)]), { message: 'BOARD.md is not UTF-8 text.', code: 'file-encoding' });
  await assert.rejects(project.classify([file('BOARD.md', Buffer.from([0xff]))]), { message: 'BOARD.md is not UTF-8 text.', code: 'file-encoding' });
});

test('refuses traversal, duplicate project files, and nested competing boards', async () => {
  const entries = Object.entries(board()).map(([name, source]) => ({ name, source }));
  for (const path of ['../BOARD.md', '/BOARD.md', 'C:\\BOARD.md', 'diagrams/../outside.ledgerdraw',
    'diagrams/.. /outside.ledgerdraw', 'diagrams/C:/outside.ledgerdraw']) {
    await assert.rejects(project.classify([zip([...entries, { name: path, source: drawing }])]), { message: 'This ZIP copy could not be opened.' });
  }
  await assert.rejects(project.classify([zip([...entries, entries[0]])]), { code: 'duplicate-import-file' });
  await assert.rejects(project.classify([zip([...entries, { name: 'another/BOARD.md', source: bundle.boardSource }])]),
    { message: 'This copy has more than one BOARD.md.' });
});

test('classifies vendor ZIPs together and exposes their central directory without reading artwork', async () => {
  const svg = '<svg viewBox="0 0 8 8"><path d="M0 0h8v8H0z"/></svg>';
  const azure = zip([{ name: 'Azure_Public_Service_Icons/Icons/security/10245-icon-service-Key-Vaults.svg', source: svg }], {}, 'azure.zip');
  const google = zip([{ name: 'Unique Icons/BigQuery/BigQuery.svg', source: svg }], {}, 'core.zip');
  const result = await project.classify([azure, google]);
  assert.equal(result.kind, 'icons');
  assert.deepEqual(result.files.map(item => item.provider), ['azure', 'google']);
  const archive = await project.iconArchive(azure);
  assert.equal(archive.entries.length, 1);
  assert.equal(await archive.read(archive.entries[0]), svg);
  await assert.rejects(project.iconArchive(zip([{ name: 'Icons/same.svg', source: svg }, { name: 'Icons/same.svg', source: svg }], {}, 'azure.zip')),
    { message: 'This icon ZIP has duplicate filenames.' });
  assert.equal((await project.classify([file('key.svg', svg, 'Azure_Public_Service_Icons/Icons/security/key.svg')])).kind, 'icons');
});

test('vendor and project ZIPs read once into memory rather than slicing each picture in Safari', async () => {
  const svg = '<svg viewBox="0 0 8 8"><path d="M0 0h8v8H0z"/></svg>';
  const tracked = (name, data) => {
    const calls = [];
    const input = file(name, data);
    return { calls, input: { name, size: input.size, slice(start, end) { calls.push([start, end]); return input.slice(start, end); } } };
  };
  const vendor = tracked('azure.zip', makeZip(Array.from({ length: 20 }, (_, index) => ({ name: `Icons/${index}.svg`, source: svg }))));
  const archive = await project.iconArchive(vendor.input);
  await Promise.all(archive.entries.map(entry => archive.read(entry)));
  assert.deepEqual(vendor.calls, [[0, vendor.input.size]]);
  const copy = tracked('copy.zip', makeZip([
    ...Object.entries(board()).map(([name, source]) => ({ name, source })),
    ...Array.from({ length: 20 }, (_, index) => ({ name: `diagrams/packs/${index}.ledgerpack.json`, source: '{}' })),
  ]));
  assert.equal((await project.classify([copy.input])).kind, 'project');
  assert.equal(copy.calls.filter(([start, end]) => start === 0 && end === copy.input.size).length, 1);
  assert.ok(copy.calls.length <= 4, `The project ZIP made ${copy.calls.length} reads`);
});

test('a repository ZIP larger than 64 MiB reads only its directory and managed files', async () => {
  const entries = Object.entries(board()).map(([name, source]) => ({ name: `repo/${name}`, source }));
  entries.push({ name: 'repo/films/large.bin', source: '', size: 90 * 1024 * 1024, method: 99, flags: 1 });
  const actual = makeZip(entries);
  const central = actual.readUInt32LE(actual.length - 6);
  const size = 90 * 1024 * 1024;
  const logicalCentral = size - (actual.length - central);
  actual.writeUInt32LE(logicalCentral, actual.length - 6);
  const calls = [];
  const input = { name: 'github-with-films.zip', size, slice(start, end) {
    calls.push([start, end]);
    return { async arrayBuffer() {
      if (end - start > 1024 * 1024) throw new Error('The repository ZIP must not be read in full');
      const result = new Uint8Array(end - start);
      const copy = (from, to, offset) => {
        const left = Math.max(start, from);
        const right = Math.min(end, to);
        if (right > left) result.set(actual.subarray(left - offset, right - offset), left - start);
      };
      copy(0, central, 0);
      copy(logicalCentral, size, logicalCentral - central);
      return result.buffer;
    } };
  } };
  const result = await project.classify([input]);
  assert.equal(result.kind, 'project');
  assert.deepEqual([...result.files.keys()], project.BOARD);
  assert.ok(calls.every(([start, end]) => end - start <= 1024 * 1024));
  assert.ok(calls.reduce((total, [start, end]) => total + end - start, 0) < 1024 * 1024);
  assert.ok(!calls.some(([start, end]) => start === 0 && end === size));
});
