'use strict';

/**
 * Deterministic board fixtures shared by every test layer.
 *
 * Every helper that rewrites a section fails loudly when its anchor is missing.
 * A silent `String.prototype.replace` no-op previously let two analytics tests
 * assert against a board that never received the cards they described, so the
 * suite stayed green while the fixtures were wrong and then failed only after an
 * unrelated heading change. Anchors are contract, not convenience.
 */

const COLUMN_HEADINGS = ['Inbox', 'Next', 'Doing', 'Review / Blocked', 'Done'];

const EMPTY_MARKER = '<!-- empty -->';

const CONFIG = `# Config

\`\`\`json
{"version":1,"workspace":{"name":"Test"},"appearance":{"accent":"#e24a35","density":"comfortable"},"entities":[{"id":"internal","name":"Internal","color":"#167d74"}]}
\`\`\`
`;

const CURRENT_COLUMNS = [
  { id: 'inbox', name: 'Inbox' },
  { id: 'next', name: 'Next' },
  { id: 'doing', name: 'Doing' },
  { id: 'blocked', name: 'Review / Blocked' },
  { id: 'done', name: 'Done' },
];

function configMarkdown(config) {
  return `# Kanban Configuration

\`\`\`json
${JSON.stringify(config, null, 2)}
\`\`\`
`;
}

const CURRENT_CONFIG = configMarkdown({
  version: 1,
  workspace: {
    name: 'Current board',
    boardTitle: 'Current board',
    timezone: 'Etc/UTC',
  },
  appearance: {
    accent: '#e24a35',
    density: 'comfortable',
  },
  columns: CURRENT_COLUMNS,
  entities: [
    { id: 'internal', name: 'Internal', color: '#167d74' },
  ],
  people: [
    { id: 'alex-smith', name: 'Alex Smith', color: '#7257b5' },
  ],
});

const LEGACY_CONFIG = configMarkdown({
  workspace: {
    name: 'Legacy board',
  },
  appearance: {
    accent: '#e24a35',
    density: 'comfortable',
  },
  customers: [
    { id: 'internal', name: 'Internal', color: '#167d74' },
  ],
  people: [
    { id: 'alex-smith', name: 'Alex Smith', color: '#7257b5' },
  ],
});

const FUTURE_FIELDS_CONFIG = configMarkdown({
  version: 1,
  workspace: {
    name: 'Extension-capable board',
    boardTitle: 'Extension-capable board',
    timezone: 'Etc/UTC',
    futureWorkspaceField: { mode: 'preserve' },
  },
  appearance: {
    accent: '#e24a35',
    density: 'comfortable',
  },
  columns: CURRENT_COLUMNS,
  entities: [
    {
      id: 'internal',
      name: 'Internal',
      color: '#167d74',
      futureLabelField: 'preserve',
    },
  ],
  people: [],
  futureBundleField: true,
});

const FUTURE_VERSION_CONFIG = configMarkdown({
  version: 2,
  workspace: {
    name: 'Future board',
  },
  appearance: {
    accent: '#e24a35',
    density: 'comfortable',
  },
  columns: CURRENT_COLUMNS,
  entities: [
    { id: 'internal', name: 'Internal', color: '#167d74' },
  ],
  people: [],
});

const AMBIGUOUS_MIGRATION_CONFIG = configMarkdown({
  version: 1,
  workspace: {
    name: 'Ambiguous board',
  },
  entities: [
    { id: 'internal', name: 'Internal', color: '#167d74' },
  ],
  customers: [
    { id: 'legacy-internal', name: 'Legacy Internal', color: '#7257b5' },
  ],
  people: [],
  columns: CURRENT_COLUMNS,
});

const HISTORY = '# History\n\n## Events\n';

const EMPTY_BOARD = `# Test Board\n\n${COLUMN_HEADINGS
  .map((heading) => `---\n\n## ${heading}\n\n${EMPTY_MARKER}\n`)
  .join('\n')}`;

/**
 * Replace the body of one board column.
 *
 * @throws {Error} when the column heading is absent, so a renamed or removed
 *   column can never produce a fixture that silently keeps its default body.
 */
function withColumn(source, heading, body) {
  const anchor = `## ${heading}\n\n${EMPTY_MARKER}`;
  if (!source.includes(anchor)) {
    throw new Error(
      `Board fixture anchor "${anchor.replace(/\n/g, '\\n')}" is missing. `
        + `Known columns: ${COLUMN_HEADINGS.join(', ')}.`,
    );
  }
  return source.replace(anchor, `## ${heading}\n\n${body}`);
}

/** Build a board from a map of column heading to Markdown body. */
function buildBoard(columns = {}) {
  return Object.entries(columns).reduce(
    (source, [heading, body]) => withColumn(source, heading, body),
    EMPTY_BOARD,
  );
}

/** Place one Markdown card body in a single column. */
function boardWith(cardLine, column = 'Inbox') {
  return buildBoard({ [column]: cardLine });
}

/** Two Inbox cards joined by the supplied separator, for blank-line diagnostics. */
function boardWithTwoCards(separator = '\n') {
  return boardWith([
    '- [ ] AO-001 — First ticket · P1 · area:internal\n    - **Description:** First description.',
    '- [ ] AO-002 — Second ticket · P2 · area:internal\n    - **Description:** Second description.',
  ].join(separator));
}

/**
 * A board whose Doing heading still carries the legacy `(WIP <= 3)` suffix.
 * Existing boards keep that heading, so parsing must continue to accept it.
 */
function legacyBoardWithManyDoingCards(cardCount) {
  const doingCards = Array.from({ length: cardCount }, (_, index) => (
    `- [ ] AO-${String(index + 1).padStart(3, '0')} — Doing ticket ${index + 1} · P2 · area:internal`
  )).join('\n\n');
  return buildBoard({
    Inbox: '- [ ] AO-101 — Inbox ticket · P2 · area:internal',
    Doing: `${doingCards}`,
  }).replace('## Doing\n', '## Doing `(WIP <= 3)`\n');
}

/** Render a card line without needing to remember the separator characters. */
function card({ id, title, priority = 'P2', area = 'internal', done = false, details = [] }) {
  const checkbox = done ? 'x' : ' ';
  const lines = [`- [${checkbox}] ${id} — ${title} · ${priority} · area:${area}`];
  for (const [label, value] of details) {
    lines.push(`    - **${label}:** ${value}`);
  }
  return lines.join('\n');
}

module.exports = {
  AMBIGUOUS_MIGRATION_CONFIG,
  CONFIG,
  COLUMN_HEADINGS,
  CURRENT_COLUMNS,
  CURRENT_CONFIG,
  EMPTY_BOARD,
  EMPTY_MARKER,
  FUTURE_FIELDS_CONFIG,
  FUTURE_VERSION_CONFIG,
  HISTORY,
  LEGACY_CONFIG,
  boardWith,
  boardWithTwoCards,
  buildBoard,
  card,
  legacyBoardWithManyDoingCards,
  withColumn,
};
