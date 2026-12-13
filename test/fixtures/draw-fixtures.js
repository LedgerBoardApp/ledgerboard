'use strict';

// Shared Draw note fixtures. The receipt-delivery example is the public worked
// example in docs/draw/examples/receipt-delivery; the incorrect variant lives
// beside this file and is a test fixture only. Every loader fails loudly when
// a file is missing or no longer looks like what it promises, so a test never
// runs against a plausible substitute.

const fs = require('node:fs');
const path = require('node:path');

const REPOSITORY_ROOT = path.resolve(__dirname, '..', '..');
const EXAMPLE_DIRECTORY = 'docs/draw/examples/receipt-delivery';
const MARKER = '<!-- ledgerboard-draw-note: v1 -->';

const RECEIPT_EXAMPLE_PATHS = Object.freeze({
  directory: EXAMPLE_DIRECTORY,
  base: `${EXAMPLE_DIRECTORY}/base/receipt-delivery.md`,
  proposed: `${EXAMPLE_DIRECTORY}/proposed/receipt-delivery.md`,
  board: `${EXAMPLE_DIRECTORY}/board`,
  expectedChanges: `${EXAMPLE_DIRECTORY}/expected-changes.json`,
  incorrect: 'test/fixtures/draw/receipt-delivery-incorrect.md',
  template: 'docs/draw/note-template.md',
});

function readRepositoryFile(relativePath) {
  const absolutePath = path.join(REPOSITORY_ROOT, ...relativePath.split('/'));
  if (!fs.existsSync(absolutePath)) {
    throw new Error(`Draw fixture is missing: ${relativePath}`);
  }
  return fs.readFileSync(absolutePath, 'utf8');
}

function readNote(relativePath) {
  const source = readRepositoryFile(relativePath);
  if (!source.startsWith(`${MARKER}\n`)) {
    throw new Error(`Draw fixture ${relativePath} no longer starts with the v1 profile marker.`);
  }
  return source;
}

/** The public receipt-delivery example: base and proposed notes, board, and intended changes. */
function loadReceiptExample() {
  const expectedChanges = JSON.parse(readRepositoryFile(RECEIPT_EXAMPLE_PATHS.expectedChanges));
  return {
    paths: RECEIPT_EXAMPLE_PATHS,
    baseSource: readNote(RECEIPT_EXAMPLE_PATHS.base),
    proposedSource: readNote(RECEIPT_EXAMPLE_PATHS.proposed),
    board: {
      boardSource: readRepositoryFile(`${RECEIPT_EXAMPLE_PATHS.board}/BOARD.md`),
      configSource: readRepositoryFile(`${RECEIPT_EXAMPLE_PATHS.board}/KANBAN-CONFIG.md`),
      historySource: readRepositoryFile(`${RECEIPT_EXAMPLE_PATHS.board}/KANBAN-HISTORY.md`),
    },
    expectedChanges,
  };
}

/**
 * The intentionally incorrect proposal. Its prose matches the real proposal,
 * but its graph drops the direct checkout -> payments edge and routes payment
 * authorization through the worker. `actualChanges` is what a correct
 * comparison against the example base must report.
 */
function loadIncorrectReceiptProposal() {
  const source = readNote(RECEIPT_EXAMPLE_PATHS.incorrect);
  if (!source.includes('TEST FIXTURE, intentionally incorrect')) {
    throw new Error('The incorrect receipt proposal must identify itself as a test fixture.');
  }
  return {
    path: RECEIPT_EXAMPLE_PATHS.incorrect,
    source,
    defect: 'The stated synchronous payment path checkout -> payments is removed and replaced by receipt_worker -> payments.',
    actualChanges: {
      nodes: {
        added: [
          { id: 'receipt_queue', label: 'Receipt queue' },
          { id: 'receipt_worker', label: 'Receipt worker' },
        ],
        removed: [],
        relabeled: [],
      },
      edges: {
        added: [
          { from: 'checkout', to: 'receipt_queue', label: 'enqueue order' },
          { from: 'receipt_queue', to: 'receipt_worker', label: 'deliver' },
          { from: 'receipt_worker', to: 'payments', label: 'authorize payment' },
          { from: 'receipt_worker', to: 'mailer', label: 'send receipt' },
        ],
        removed: [
          { from: 'checkout', to: 'payments', label: 'authorize payment' },
          { from: 'checkout', to: 'mailer', label: 'send receipt' },
        ],
        relabeled: [],
      },
    },
  };
}

function loadNoteTemplate() {
  return readNote(RECEIPT_EXAMPLE_PATHS.template);
}

module.exports = {
  MARKER,
  RECEIPT_EXAMPLE_PATHS,
  loadIncorrectReceiptProposal,
  loadNoteTemplate,
  loadReceiptExample,
};
