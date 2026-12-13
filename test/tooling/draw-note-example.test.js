'use strict';

const assert = require('node:assert/strict');
const childProcess = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const drawNote = require('../../src/webview/draw-note.js');
const model = require('../../src/webview/board-model.js');
const {
  RECEIPT_EXAMPLE_PATHS,
  loadIncorrectReceiptProposal,
  loadNoteTemplate,
  loadReceiptExample,
} = require('../fixtures/draw-fixtures.js');
const { REPOSITORY_ROOT } = require('../helpers/repository.js');

const VALIDATE_CLI = path.join(REPOSITORY_ROOT, 'scripts', 'validate-board.js');

function read(relativePath) {
  return fs.readFileSync(path.join(REPOSITORY_ROOT, ...relativePath.split('/')), 'utf8');
}

function sha256(relativePath) {
  const bytes = fs.readFileSync(path.join(REPOSITORY_ROOT, ...relativePath.split('/')));
  return `sha256:${crypto.createHash('sha256').update(bytes).digest('hex')}`;
}

function parseSupported(source, label) {
  const note = drawNote.parseNote(source);
  assert.equal(note.status, 'supported', `${label}: ${JSON.stringify(note.diagnostics)}`);
  assert.deepEqual(note.diagnostics, [], `${label} must be canonical with no warnings.`);
  assert.equal(note.flow.canonical, true, `${label} must use the canonical flow form.`);
  return note;
}

// A test-only set difference keyed by node ID and by the ordered edge pair. It
// checks the example's stated intent; it is not the comparison model.
function graphChanges(base, proposed) {
  const keyed = (items, key) => new Map(items.map((item) => [key(item), item]));
  const edgeKey = (edge) => `${edge.from}->${edge.to}`;
  const diff = (before, after, key, project, labelOf) => {
    const left = keyed(before, key);
    const right = keyed(after, key);
    return {
      added: [...right].filter(([id]) => !left.has(id)).map(([, item]) => project(item)),
      removed: [...left].filter(([id]) => !right.has(id)).map(([, item]) => project(item)),
      relabeled: [...right]
        .filter(([id, item]) => left.has(id) && labelOf(left.get(id)) !== labelOf(item))
        .map(([id, item]) => ({ key: id, from: labelOf(left.get(id)), to: labelOf(item) })),
    };
  };
  return {
    nodes: diff(base.nodes, proposed.nodes, (node) => node.id, ({ id, label }) => ({ id, label }), (node) => node.label),
    edges: diff(base.edges, proposed.edges, edgeKey, ({ from, to, label }) => ({ from, to, label }), (edge) => edge.label),
  };
}

function boardCardIds(boardDirectory) {
  const result = model.validateBundleSources(
    read(`${boardDirectory}/BOARD.md`),
    read(`${boardDirectory}/KANBAN-CONFIG.md`),
    read(`${boardDirectory}/KANBAN-HISTORY.md`),
  );
  return result.board.columns.flatMap((column) => column.cards.map((card) => card.id));
}

function linkedBoardDirectory(notePath, ticket) {
  assert.ok(ticket && ticket.kind === 'board' && ticket.board, `${notePath} must link its ticket to a board.`);
  return path.posix.dirname(path.posix.join(path.posix.dirname(notePath), ticket.board));
}

test('the worked example contains exactly the documented files', () => {
  const list = (relativePath) => fs.readdirSync(path.join(REPOSITORY_ROOT, ...relativePath.split('/'))).sort();
  assert.deepEqual(list(RECEIPT_EXAMPLE_PATHS.directory), ['README.md', 'base', 'board', 'expected-changes.json', 'proposed']);
  assert.deepEqual(list(`${RECEIPT_EXAMPLE_PATHS.directory}/base`), ['receipt-delivery.md']);
  assert.deepEqual(list(`${RECEIPT_EXAMPLE_PATHS.directory}/proposed`), ['receipt-delivery.md']);
  assert.deepEqual(list(RECEIPT_EXAMPLE_PATHS.board), ['BOARD.md', 'KANBAN-CONFIG.md', 'KANBAN-HISTORY.md']);
});

test('the base and proposed example notes match the documented profile in canonical form', () => {
  const example = loadReceiptExample();
  const base = parseSupported(example.baseSource, 'base note');
  const proposed = parseSupported(example.proposedSource, 'proposed note');

  assert.equal(base.flow.graph.direction, proposed.flow.graph.direction);
  assert.match(proposed.reason, /stops calling the mailer directly/);
  assert.match(proposed.unchanged, /Payment authorization stays synchronous/);
});

test('the synthetic board passes the existing board validator', () => {
  const result = childProcess.spawnSync(
    process.execPath,
    [VALIDATE_CLI, path.join(REPOSITORY_ROOT, ...RECEIPT_EXAMPLE_PATHS.board.split('/'))],
    { encoding: 'utf8' },
  );
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Kanban bundle valid: bundle format v1, 3 tickets/);
});

test('both example notes link to a ticket that exists on the synthetic board', () => {
  const example = loadReceiptExample();
  for (const [notePath, source, ticketId] of [
    [RECEIPT_EXAMPLE_PATHS.base, example.baseSource, example.expectedChanges.ticket.base],
    [RECEIPT_EXAMPLE_PATHS.proposed, example.proposedSource, example.expectedChanges.ticket.proposed],
  ]) {
    const { ticket } = drawNote.parseNote(source);
    const boardDirectory = linkedBoardDirectory(notePath, ticket);
    assert.equal(boardDirectory, RECEIPT_EXAMPLE_PATHS.board, `${notePath} links to the wrong board.`);
    assert.equal(ticket.id, ticketId);
    assert.deepEqual(drawNote.resolveTicket(ticket, boardCardIds(boardDirectory)), { status: 'found', id: ticketId });
  }
});

test('the recorded base identity is a known file whose hash matches the base note bytes', () => {
  const { expectedChanges } = loadReceiptExample();
  assert.deepEqual(drawNote.validateBaseReference(expectedChanges.base), []);
  assert.equal(expectedChanges.base.kind, 'file');
  assert.equal(expectedChanges.base.path, RECEIPT_EXAMPLE_PATHS.base);
  assert.equal(expectedChanges.proposed.path, RECEIPT_EXAMPLE_PATHS.proposed);
  assert.equal(expectedChanges.board, RECEIPT_EXAMPLE_PATHS.board);
  assert.equal(
    expectedChanges.base.sha256,
    sha256(RECEIPT_EXAMPLE_PATHS.base),
    'The base note changed; update expected-changes.json only if the new base is intended.',
  );
  assert.equal(expectedChanges.profileVersion, drawNote.PROFILE_VERSION);
});

test('the intended semantic changes match the two example graphs', () => {
  const example = loadReceiptExample();
  const base = drawNote.parseNote(example.baseSource);
  const proposed = drawNote.parseNote(example.proposedSource);
  const changes = graphChanges(base.flow.graph, proposed.flow.graph);

  assert.deepEqual(changes.nodes, example.expectedChanges.nodes);
  assert.deepEqual(changes.edges, example.expectedChanges.edges);

  const statementsChanged = ['title', 'reason', 'unchanged']
    .filter((field) => base[field] !== proposed[field]);
  if (base.ticket.id !== proposed.ticket.id) statementsChanged.splice(1, 0, 'ticket');
  assert.deepEqual(statementsChanged, example.expectedChanges.statementsChanged);

  for (const edge of example.expectedChanges.statedUnchanged.edges) {
    for (const [name, note] of [['base', base], ['proposed', proposed]]) {
      const match = note.flow.graph.edges.find((candidate) => candidate.from === edge.from && candidate.to === edge.to);
      assert.ok(match, `The stated unchanged edge ${edge.from} -> ${edge.to} is missing from the ${name} note.`);
      assert.equal(match.label, edge.label);
    }
  }
});

test('the incorrect variant is profile-valid but breaks the stated unchanged payment edge', () => {
  const example = loadReceiptExample();
  const incorrect = loadIncorrectReceiptProposal();
  const note = parseSupported(incorrect.source, 'incorrect fixture');
  const proposed = drawNote.parseNote(example.proposedSource);

  assert.equal(note.unchanged, proposed.unchanged, 'The fixture must keep the same prose so only the graph is wrong.');
  assert.equal(note.reason, proposed.reason);
  assert.equal(linkedBoardDirectory(incorrect.path, note.ticket), RECEIPT_EXAMPLE_PATHS.board);

  const changes = graphChanges(drawNote.parseNote(example.baseSource).flow.graph, note.flow.graph);
  assert.deepEqual(changes, incorrect.actualChanges);
  const [payment] = example.expectedChanges.statedUnchanged.edges;
  assert.ok(
    changes.edges.removed.some((edge) => edge.from === payment.from && edge.to === payment.to),
    'The fixture must remove the payment edge that its prose claims is unchanged.',
  );
});

test('the copyable template is itself a supported note', () => {
  const note = parseSupported(loadNoteTemplate(), 'template');
  assert.deepEqual(note.ticket, { kind: 'board', id: 'AO-001', board: null });
});

test('the profile document lists every diagnostic code with its severity', () => {
  const guide = read('docs/draw-notes.md');
  for (const [code, severity] of Object.entries(drawNote.DIAGNOSTIC_CODES)) {
    assert.ok(
      guide.includes(`| \`${code}\` | ${severity} |`),
      `docs/draw-notes.md must document ${code} as ${severity}.`,
    );
  }
  assert.ok(guide.includes(drawNote.MARKER), 'The profile document must show the exact marker.');
  for (const relativePath of [RECEIPT_EXAMPLE_PATHS.template, RECEIPT_EXAMPLE_PATHS.directory]) {
    assert.ok(guide.includes(relativePath), `docs/draw-notes.md must link ${relativePath}.`);
  }
});

test('the README links the Draw note profile', () => {
  assert.match(read('README.md'), /\]\(docs\/draw-notes\.md\)/);
});
