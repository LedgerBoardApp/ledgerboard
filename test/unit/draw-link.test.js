const assert = require('node:assert/strict');
const test = require('node:test');

const link = require('../../src/webview/draw-link.js');
const drawNote = require('../../src/webview/draw-note.js');
const { loadReceiptExample } = require('../fixtures/draw-fixtures.js');

test('a ticket note has one deterministic board-relative path', () => {
  assert.equal(link.notePathForTicket('AO-002'), 'draw/ao-002.md');
  assert.equal(link.noteFileNameForTicket('AO-1234'), 'ao-1234.md');
  for (const unsafe of ['../AO-002', 'AO-2', 'ao-002', 'AO-002/../x', '', null]) {
    assert.throws(() => link.notePathForTicket(unsafe), /ticket ID such as AO-001/);
  }
});

test('new notes are supported, canonical, and linked back to the board that holds them', () => {
  const source = link.createTicketNote({ id: 'AO-002', title: '  Queue\nreceipts  ' });
  const note = drawNote.parseNote(source);
  assert.equal(note.status, 'supported');
  assert.deepEqual(note.diagnostics, []);
  assert.equal(note.title, 'Queue receipts');
  assert.deepEqual(note.ticket, { kind: 'board', id: 'AO-002', board: '../BOARD.md' });
  assert.equal(link.classifyTicketNote(source, 'AO-002').status, 'linked');

  assert.equal(drawNote.parseNote(link.createTicketNote({ id: 'AO-003', title: '# ' })).title, 'Decision for AO-003');
  const standalone = drawNote.parseNote(link.createStandaloneNote());
  assert.equal(standalone.status, 'supported');
  assert.equal(standalone.ticket, null);
  assert.equal(standalone.title, 'Name the design decision');
});

test('association uses the note location and its board link, never a bare ID across boards', () => {
  const linked = link.createTicketNote({ id: 'AO-002', title: 'Queue receipts' });
  const cases = [
    [linked.replace('Ticket: [AO-002](../BOARD.md)', 'Ticket: [AO-002](./../BOARD.md)'), 'linked', true],
    [linked.replace('Ticket: [AO-002](../BOARD.md)', 'Ticket: AO-002'), 'location-only', true],
    [linked.replace('Ticket: [AO-002](../BOARD.md)', 'Ticket: [AO-003](../BOARD.md)'), 'other-ticket', false],
    [linked.replace('Ticket: [AO-002](../BOARD.md)', 'Ticket: [AO-002](../../other/BOARD.md)'), 'other-board', false],
    [linked.replace('Ticket: [AO-002](../BOARD.md)', 'Ticket: [AO-002](../../../../BOARD.md)'), 'other-board', false],
    [linked.replace('Ticket: [AO-002](../BOARD.md)', 'Ticket: <https://example.com/issues/2>'), 'external-link', false],
    [linked.replace('Ticket: [AO-002](../BOARD.md)\n', ''), 'unlinked', false],
    [linked.replace('Ticket: [AO-002](../BOARD.md)', 'Ticket: [AO-002](/BOARD.md)'), 'invalid-ticket', false],
    ['# Ordinary notes\n', 'not-a-note', false],
  ];
  for (const [source, status, associated] of cases) {
    const result = link.classifyTicketNote(source, 'AO-002');
    assert.equal(result.status, status, source);
    assert.equal(result.associated, associated, status);
    if (status !== 'linked') assert.match(result.message, /draw\/ao-002\.md/);
  }
  assert.equal(link.classifyTicketNote(cases[2][0], 'AO-002').linkedTicket, 'AO-003');
});

test('a save writes only over the exact base it opened and never replaces a new or missing file', () => {
  const base = 'base\n';
  const proposed = 'proposed\n';
  assert.deepEqual(link.planNoteSave({ base, current: base, proposed }), { action: 'write' });
  assert.deepEqual(link.planNoteSave({ base: null, current: null, proposed }), { action: 'create' });
  assert.deepEqual(link.planNoteSave({ base, current: proposed, proposed }), { action: 'unchanged' });
  assert.deepEqual(link.planNoteSave({ base, current: 'edited elsewhere\n', proposed }), { action: 'conflict', reason: 'changed' });
  assert.deepEqual(link.planNoteSave({ base, current: null, proposed }), { action: 'conflict', reason: 'removed' });
  assert.deepEqual(link.planNoteSave({ base: null, current: 'someone else\n', proposed }), { action: 'conflict', reason: 'created' });
  assert.deepEqual(link.planNoteSave({ base: 'a\r\n', current: 'a\n', proposed }), { action: 'conflict', reason: 'changed' });
  assert.throws(() => link.planNoteSave({ base, current: base }), /proposed text/);

  for (const reason of ['changed', 'created', 'removed']) {
    assert.match(link.describeConflict(reason, 'draw/ao-002.md'), /^draw\/ao-002\.md .*(kept)/);
  }
  assert.match(link.describeConflict('changed'), /^The note changed/);
});

test('downloads keep the note file name or derive one from the title', () => {
  const { proposedSource } = loadReceiptExample();
  assert.equal(link.downloadFileName(proposedSource, 'draw/ao-002.md'), 'ao-002.md');
  assert.equal(link.downloadFileName(proposedSource, null), 'deliver-receipts-through-a-queue.md');
  assert.equal(link.downloadFileName('not a note', undefined), 'decision-note.md');
  assert.equal(link.downloadFileName(link.createStandaloneNote({ title: '!!!' }), null), 'decision-note.md');
});
