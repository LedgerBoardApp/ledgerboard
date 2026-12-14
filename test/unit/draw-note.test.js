'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');

const drawNote = require('../../src/webview/draw-note.js');

const DEFAULT_FLOW = [
  'flowchart LR',
  '    checkout["Checkout service"]',
  '    mailer["Receipt mailer"]',
  '    checkout -->|"send receipt"| mailer',
].join('\n');

function buildNote({
  marker = drawNote.MARKER,
  title = '# Deliver receipts',
  ticket = 'Ticket: AO-002',
  reason = '## Reason\n\nCheckout stops calling the mailer.',
  unchanged = '## Unchanged\n\nPayment stays synchronous.',
  flow = DEFAULT_FLOW,
  flowSection = null,
  extra = '',
} = {}) {
  const parts = [marker, title, ticket, reason, unchanged];
  parts.push(flowSection === null ? `## Flow\n\n\`\`\`mermaid\n${flow}\n\`\`\`` : flowSection);
  if (extra) parts.push(extra);
  return `${parts.filter((part) => part !== null).join('\n\n')}\n`;
}

function codes(source) {
  return drawNote.parseNote(source).diagnostics.map((item) => item.code);
}

function flowCodes(flow) {
  return codes(buildNote({ flow }));
}

test('a complete canonical note is supported and exposes its statements and graph', () => {
  const note = drawNote.parseNote(buildNote({ extra: '## Notes\n\nFree prose is allowed.' }));
  assert.equal(note.status, 'supported');
  assert.deepEqual(note.diagnostics, []);
  assert.equal(note.profileVersion, 1);
  assert.equal(note.title, 'Deliver receipts');
  assert.deepEqual(note.ticket, { kind: 'board', id: 'AO-002', board: null });
  assert.equal(note.reason, 'Checkout stops calling the mailer.');
  assert.equal(note.unchanged, 'Payment stays synchronous.');
  assert.equal(note.flow.canonical, true);
  assert.equal(note.flow.source, DEFAULT_FLOW);
  assert.deepEqual(note.flow.graph, {
    direction: 'LR',
    nodes: [
      { id: 'checkout', label: 'Checkout service', line: 19 },
      { id: 'mailer', label: 'Receipt mailer', line: 20 },
    ],
    edges: [{ from: 'checkout', to: 'mailer', label: 'send receipt', line: 21 }],
  });
});

test('a note without a ticket line is a valid standalone note', () => {
  const note = drawNote.parseNote(buildNote({ ticket: null }));
  assert.equal(note.status, 'supported');
  assert.equal(note.ticket, null);
  assert.deepEqual(drawNote.resolveTicket(note.ticket, ['AO-001']), { status: 'standalone' });
});

test('ticket references accept board IDs, relative board links, and opaque https links', () => {
  assert.deepEqual(drawNote.parseTicketReference('[AO-010](../board/BOARD.md)'), {
    ticket: { kind: 'board', id: 'AO-010', board: '../board/BOARD.md' },
  });
  assert.deepEqual(drawNote.parseTicketReference('<https://example.com/owner/repo/issues/12>'), {
    ticket: { kind: 'link', url: 'https://example.com/owner/repo/issues/12', text: 'https://example.com/owner/repo/issues/12' },
  });
  assert.deepEqual(drawNote.parseTicketReference('[Issue 12](https://example.com/issues/12)'), {
    ticket: { kind: 'link', url: 'https://example.com/issues/12', text: 'Issue 12' },
  });
  assert.equal(drawNote.parseTicketReference('https://example.com/issues/12').ticket.kind, 'link');

  for (const target of ['https://example.com/BOARD.md', '/abs/BOARD.md', '../board/README.md']) {
    assert.equal(drawNote.parseTicketReference(`[AO-010](${target})`).error, 'invalid-ticket-board-link', target);
  }
  for (const value of ['AO-1', 'http://example.com/issue', 'ticket 12', '']) {
    assert.equal(drawNote.parseTicketReference(value).error, 'invalid-ticket', value);
  }
});

test('ticket resolution never fetches and distinguishes found, missing, unresolved, and links', () => {
  const board = { kind: 'board', id: 'AO-002', board: null };
  assert.deepEqual(drawNote.resolveTicket(board, ['AO-001', 'AO-002']), { status: 'found', id: 'AO-002' });
  assert.deepEqual(drawNote.resolveTicket(board, ['AO-001']), { status: 'not-found', id: 'AO-002' });
  assert.deepEqual(drawNote.resolveTicket(board), { status: 'unresolved', id: 'AO-002' });
  assert.deepEqual(
    drawNote.resolveTicket({ kind: 'link', url: 'https://example.com/1', text: 'x' }, ['AO-001']),
    { status: 'link', url: 'https://example.com/1' },
  );
});

test('ticket problems are invalid and report the offending line', () => {
  const bad = drawNote.parseNote(buildNote({ ticket: 'Ticket: see board' }));
  assert.equal(bad.status, 'invalid');
  assert.deepEqual(bad.diagnostics.map(({ code, line }) => [code, line]), [['invalid-ticket', 5]]);
  assert.deepEqual(codes(buildNote({ ticket: 'Ticket: [AO-002](board.md)' })), ['invalid-ticket-board-link']);
  assert.deepEqual(codes(buildNote({ ticket: 'Ticket: AO-001\nTicket: AO-002' })), ['multiple-tickets']);
  // A Ticket: line inside a code block is content, not a reference.
  const fenced = drawNote.parseNote(buildNote({ ticket: '```text\nTicket: AO-009\n```' }));
  assert.equal(fenced.status, 'supported');
  assert.equal(fenced.ticket, null);
});

test('files without the v1 marker are never treated as notes', () => {
  const plain = drawNote.parseNote('# Notes\n\nOrdinary Markdown.\n');
  assert.equal(plain.status, 'unsupported');
  assert.deepEqual(plain.diagnostics.map((item) => item.code), ['missing-profile-marker']);
  assert.equal(plain.flow, null);

  const future = drawNote.parseNote(buildNote({ marker: '<!-- ledgerboard-draw-note: v2 -->' }));
  assert.equal(future.status, 'unsupported');
  assert.equal(future.profileVersion, 2);
  assert.deepEqual(future.diagnostics.map((item) => item.code), ['unsupported-profile-version']);

  const misplaced = drawNote.parseNote(`\n${buildNote()}`);
  assert.equal(misplaced.status, 'invalid');
  assert.deepEqual(misplaced.diagnostics.map(({ code, line }) => [code, line]), [['misplaced-profile-marker', 2]]);
});

test('non-string and oversized input is rejected without parsing', () => {
  assert.deepEqual(codes(undefined), ['not-a-string']);
  assert.equal(drawNote.parseNote(42).status, 'invalid');
  const large = drawNote.parseNote(`${drawNote.MARKER}\n${'x'.repeat(drawNote.MAX_NOTE_LENGTH)}`);
  assert.equal(large.status, 'invalid');
  assert.deepEqual(large.diagnostics.map((item) => item.code), ['note-too-large']);
});

test('required statements are enforced', () => {
  assert.deepEqual(codes(buildNote({ title: 'No title here' })), ['missing-title']);
  assert.deepEqual(codes(buildNote({ title: '# ' })), ['missing-title']);
  assert.deepEqual(codes(buildNote({ title: '# One\n\n# Two' })), ['multiple-titles']);
  assert.deepEqual(codes(buildNote({ reason: '' })), ['missing-section']);
  assert.deepEqual(codes(buildNote({ reason: '## Reason\n\n<!-- todo -->' })), ['empty-section']);
  assert.deepEqual(codes(buildNote({ reason: '## Reason\n\n<!-- todo --> <!-- unterminated' })), ['empty-section']);
  assert.deepEqual(codes(buildNote({ reason: '## Reason\n\n<!-- hint -->\nThe real reason.' })), []);
  assert.deepEqual(codes(buildNote({ reason: '## Reason\n\nThe real reason. <!-- hint -->' })), []);
  assert.deepEqual(codes(buildNote({ unchanged: '## Unchanged\n\nA.\n\n## Unchanged\n\nB.' })), ['duplicate-section']);
  assert.deepEqual(codes(buildNote({ flowSection: '## Flow\n\nNo diagram yet.' })), ['missing-flow']);
  assert.deepEqual(codes(buildNote({ flowSection: '' })), ['missing-section', 'missing-flow']);
  // Headings inside a fenced block are content, not sections.
  assert.deepEqual(codes(buildNote({ extra: '```markdown\n# Not a title\n## Reason\n```' })), []);
  // Closing hashes on an ATX heading are not part of its text.
  assert.equal(drawNote.parseNote(buildNote({ title: '# Deliver receipts #' })).title, 'Deliver receipts');
});

test('the note has exactly one Mermaid block and it lives under Flow', () => {
  const second = `## Appendix\n\n\`\`\`mermaid\n${DEFAULT_FLOW}\n\`\`\``;
  const multiple = drawNote.parseNote(buildNote({ extra: second }));
  assert.equal(multiple.status, 'invalid');
  assert.deepEqual(multiple.diagnostics.map((item) => item.code), ['multiple-flows']);
  assert.equal(multiple.flow, null);

  const outside = buildNote({
    reason: `## Reason\n\nBecause.\n\n\`\`\`mermaid\n${DEFAULT_FLOW}\n\`\`\``,
    flowSection: '## Flow\n\nSee above.',
  });
  assert.deepEqual(codes(outside), ['flow-outside-section']);

  const unclosed = `${buildNote({ flowSection: '' })}## Flow\n\n\`\`\`mermaid\n${DEFAULT_FLOW}\n`;
  assert.deepEqual(codes(unclosed), ['unclosed-flow']);

  assert.deepEqual(flowCodes(''), ['empty-flow']);
  // A longer or tilde fence closes only with a matching fence.
  const tilde = buildNote({ flowSection: `## Flow\n\n~~~~mermaid\n${DEFAULT_FLOW}\n\`\`\`\n~~~~` });
  assert.deepEqual(codes(tilde), ['unrecognized-statement']);
});

test('other diagram types, configuration, and headers are unsupported and left unparsed', () => {
  for (const [flow, code] of [
    ['sequenceDiagram\n    a->>b: hi', 'unsupported-diagram-type'],
    ['stateDiagram-v2\n    [*] --> a', 'unsupported-diagram-type'],
    ['graph LR\n    a["A"]', 'unsupported-flowchart-header'],
    ['flowchart\n    a["A"]', 'unsupported-flowchart-header'],
    ['flowchart LR;', 'unsupported-flowchart-header'],
    ['---\ntitle: x\n---\nflowchart LR', 'diagram-configuration'],
    ['%%{init: {"theme": "dark"}}%%\nflowchart LR', 'diagram-configuration'],
  ]) {
    const note = drawNote.parseNote(buildNote({ flow }));
    assert.equal(note.status, 'unsupported', flow);
    assert.deepEqual(note.diagnostics.map((item) => item.code), [code], flow);
    assert.equal(note.flow.graph, null);
    assert.equal(note.flow.source, flow, 'Unsupported source must be exposed unchanged.');
  }
});

test('richer flowchart syntax is unsupported rather than rewritten', () => {
  const base = 'flowchart LR\n    a["A"]\n    b["B"]\n';
  for (const [statement, code] of [
    ['%% a comment', 'unsupported-statement'],
    ['subgraph group', 'unsupported-statement'],
    ['style a fill:#f00', 'unsupported-statement'],
    ['classDef hot fill:#f00', 'unsupported-statement'],
    ['click a callback', 'unsupported-statement'],
    ['linkStyle 0 stroke:#f00', 'unsupported-statement'],
    ['direction TB', 'unsupported-statement'],
    ['a --> b;', 'unsupported-statement'],
    ['a:::hot --> b', 'unsupported-statement'],
    ['e1@{ animate: true }', 'unsupported-statement'],
    ['c["C"] --> a', 'unsupported-statement'],
    ['a --> d("D")', 'unsupported-statement'],
    ['c("Round")', 'unsupported-node-shape'],
    ['c{"Decision"}', 'unsupported-node-shape'],
    ['c[("Database")]', 'unsupported-node-shape'],
    ['c[[Subroutine]]', 'unsupported-node-shape'],
    ['c>"Flag"]', 'unsupported-node-shape'],
    ['c[Unquoted]', 'unsupported-label-text'],
    ['a --- b', 'unsupported-edge'],
    ['a -.-> b', 'unsupported-edge'],
    ['a ==> b', 'unsupported-edge'],
    ['a --o b', 'unsupported-edge'],
    ['a <--> b', 'unsupported-edge'],
    ['a ~~~ b', 'unsupported-edge'],
    ['a ---> b', 'unsupported-edge'],
    ['a -- text --> b', 'unsupported-edge'],
    ['a -->|unquoted| b', 'unsupported-edge'],
    ['a --> b --> a', 'unsupported-edge'],
    ['a & b --> a', 'unsupported-edge'],
    ['Checkout["C"]', 'unsupported-node-id'],
    ['end["End"]', 'unsupported-node-id'],
    [`${'n'.repeat(65)}["Long"]`, 'unsupported-node-id'],
    ['a --> B1', 'unsupported-node-id'],
    ['a --> click', 'unsupported-node-id'],
    ['c["say #quot;hi#quot;"]', 'unsupported-label-text'],
    ['c["<b>bold</b>"]', 'unsupported-label-text'],
    ['c[" padded"]', 'unsupported-label-text'],
    [`c["${'x'.repeat(drawNote.MAX_LABEL_LENGTH + 1)}"]`, 'unsupported-label-text'],
    ['a -->|"a `code` label"| b', 'unsupported-label-text'],
    ['c["say "hi""]', 'unrecognized-statement'],
    ['just some words', 'unrecognized-statement'],
  ]) {
    const note = drawNote.parseNote(buildNote({ flow: `${base}    ${statement}` }));
    assert.equal(note.status, 'unsupported', statement);
    assert.deepEqual(note.diagnostics.map((item) => item.code), [code], statement);
    assert.equal(note.diagnostics[0].line, 21, statement);
    assert.equal(note.flow.graph, null, statement);
  }
});

test('parallel edges are ambiguous and unsupported, while reverse edges and self-loops are fine', () => {
  const nodes = 'flowchart LR\n    a["A"]\n    b["B"]';
  assert.deepEqual(flowCodes(`${nodes}\n    a --> b\n    a -->|"again"| b`), ['parallel-edges']);
  assert.deepEqual(flowCodes(`${nodes}\n    a --> b\n    b --> a\n    a --> a`), []);
});

test('structural graph errors make a note invalid', () => {
  assert.deepEqual(flowCodes('flowchart LR\n    a["A"]\n    a["Again"]'), ['duplicate-node']);
  assert.deepEqual(flowCodes('flowchart LR\n    a["A"]\n    a --> ghost'), ['undeclared-node']);
  assert.deepEqual(flowCodes('flowchart LR\n    a[""]'), ['empty-label']);
  assert.deepEqual(flowCodes('flowchart LR\n    a["A"]\n    a -->|""| a'), ['empty-label']);
  const note = drawNote.parseNote(buildNote({ flow: 'flowchart LR\n    a["A"]\n    a --> ghost' }));
  assert.equal(note.status, 'invalid');
  assert.equal(note.diagnostics[0].line, 20);
});

test('a valid but non-canonical flow stays supported with a warning', () => {
  const loose = 'flowchart TD\n\n  a["A"]\n  a-->b\n  b["B"]';
  const note = drawNote.parseNote(buildNote({ flow: loose }));
  assert.equal(note.status, 'supported');
  assert.deepEqual(note.diagnostics.map((item) => item.code), ['non-canonical-flow']);
  assert.equal(note.flow.canonical, false);
  assert.equal(
    drawNote.formatFlowchart(note.flow.graph),
    'flowchart TD\n    a["A"]\n    b["B"]\n    a --> b',
  );
});

test('CRLF notes parse with a warning and a byte-order mark is tolerated', () => {
  const crlf = drawNote.parseNote(buildNote().replace(/\n/g, '\r\n'));
  assert.equal(crlf.status, 'supported');
  assert.deepEqual(crlf.diagnostics.map((item) => item.code), ['non-canonical-line-endings']);
  assert.equal(crlf.flow.canonical, true);

  const bom = drawNote.parseNote(`\uFEFF${buildNote()}`);
  assert.equal(bom.status, 'supported');
  assert.deepEqual(bom.diagnostics, []);
});

test('formatting is deterministic and depends only on the graph in order', () => {
  const graph = {
    direction: 'LR',
    nodes: [{ id: 'b', label: 'B' }, { id: 'a', label: 'A' }],
    edges: [{ from: 'b', to: 'a', label: null }, { from: 'a', to: 'b', label: 'back' }],
  };
  const expected = 'flowchart LR\n    b["B"]\n    a["A"]\n    b --> a\n    a -->|"back"| b';
  assert.equal(drawNote.formatFlowchart(graph), expected);
  assert.equal(drawNote.formatFlowchart(structuredClone(graph)), expected);
  const note = drawNote.parseNote(buildNote({ flow: expected }));
  assert.equal(note.flow.canonical, true);
  assert.equal(drawNote.formatFlowchart(note.flow.graph), expected);
});

test('validateGraph applies the profile to an in-memory graph', () => {
  const valid = { direction: 'LR', nodes: [{ id: 'a', label: 'A' }], edges: [{ from: 'a', to: 'a' }] };
  assert.deepEqual(drawNote.validateGraph(valid), []);
  const check = (graph) => drawNote.validateGraph(graph).map((item) => item.code);
  assert.deepEqual(check(null), ['unsupported-flowchart-header']);
  assert.deepEqual(check({ direction: 'XY', nodes: [], edges: [] }), ['unsupported-flowchart-header']);
  assert.deepEqual(check({ ...valid, nodes: [{ id: 'a', label: 'A' }, { id: 'a', label: 'B' }] }), ['duplicate-node']);
  assert.deepEqual(check({ ...valid, nodes: [{ id: 'A', label: 'A' }] }), ['unsupported-node-id', 'undeclared-node', 'undeclared-node']);
  assert.deepEqual(check({ ...valid, nodes: [{ id: 'a', label: '' }] }), ['empty-label']);
  assert.deepEqual(check({ ...valid, edges: [{ from: 'a', to: 'z', label: 'x' }] }), ['undeclared-node']);
  assert.deepEqual(check({ ...valid, edges: [{ from: 'a', to: 'END', label: null }] }), ['unsupported-node-id']);
  assert.deepEqual(check({ ...valid, edges: [{ from: 'a', to: 'a', label: 'x|y' }] }), ['unsupported-label-text']);
  assert.deepEqual(check({ ...valid, edges: [{ from: 'a', to: 'a' }, { from: 'a', to: 'a', label: 'x' }] }), ['parallel-edges']);
  assert.equal(drawNote.validateGraph({ ...valid, nodes: [{ id: 'a', label: '' }] })[0].severity, 'error');
});

test('replaceFlow rewrites only the flow body and preserves every other byte', () => {
  const source = buildNote({ extra: '## Notes\n\nKeep   this  spacing.\n<!-- and this comment -->' });
  const graph = {
    direction: 'LR',
    nodes: [
      { id: 'checkout', label: 'Checkout service' },
      { id: 'queue', label: 'Receipt queue' },
      { id: 'mailer', label: 'Receipt mailer' },
    ],
    edges: [
      { from: 'checkout', to: 'queue', label: 'enqueue receipt' },
      { from: 'queue', to: 'mailer', label: null },
    ],
  };
  const updated = drawNote.replaceFlow(source, graph);
  const flowBody = drawNote.formatFlowchart(graph);
  assert.equal(updated, source.replace(DEFAULT_FLOW, flowBody));
  assert.equal(drawNote.parseNote(updated).status, 'supported');
  assert.deepEqual(drawNote.parseNote(updated).diagnostics, []);

  // Writing the parsed graph back to a canonical note is a no-op.
  const unchanged = drawNote.parseNote(source).flow.graph;
  assert.equal(drawNote.replaceFlow(source, unchanged), source);
});

test('replaceFlow keeps CRLF line endings and a byte-order mark', () => {
  const source = `\uFEFF${buildNote().replace(/\n/g, '\r\n')}`;
  const graph = drawNote.parseNote(source).flow.graph;
  const renamed = { ...graph, nodes: graph.nodes.map((node) => (node.id === 'mailer' ? { ...node, label: 'Mail service' } : node)) };
  const updated = drawNote.replaceFlow(source, renamed);
  assert.equal(updated, source.replace('Receipt mailer', 'Mail service'));
});

test('replaceFlow refuses unsupported or invalid notes and out-of-profile graphs', () => {
  const graph = drawNote.parseNote(buildNote()).flow.graph;
  const unsupported = buildNote({ flow: `${DEFAULT_FLOW}\n    style checkout fill:#f00` });
  assert.throws(() => drawNote.replaceFlow(unsupported, graph), /this note is unsupported\. style statements/);
  assert.throws(() => drawNote.replaceFlow(buildNote({ reason: '' }), graph), /this note is invalid\. Add a "## Reason" section/);
  assert.throws(
    () => drawNote.replaceFlow(buildNote(), { ...graph, edges: [...graph.edges, { from: 'checkout', to: 'ghost' }] }),
    /outside the Draw note profile: The edge checkout --> ghost refers to ghost/,
  );
});

test('base references distinguish a known file, a confirmed new file, and an unknown base', () => {
  const hash = `sha256:${'a'.repeat(64)}`;
  const revision = 'b'.repeat(40);
  assert.deepEqual(drawNote.validateBaseReference({ kind: 'file', path: 'docs/note.md', sha256: hash, revision }), []);
  assert.deepEqual(drawNote.validateBaseReference({ kind: 'file', path: 'docs/note.md', sha256: hash }), []);
  assert.deepEqual(drawNote.validateBaseReference({ kind: 'new', path: 'docs/note.md', revision: 'c'.repeat(64) }), []);
  assert.deepEqual(drawNote.validateBaseReference({ kind: 'unknown', path: 'docs/note.md', reason: 'No base was supplied.' }), []);

  const problems = (reference) => drawNote.validateBaseReference(reference);
  assert.match(problems(null)[0], /must be an object/);
  assert.match(problems({ kind: 'file', path: 'docs/note.md' })[0], /sha256:<64 lowercase hex>/);
  assert.match(problems({ kind: 'file', path: 'docs/note.md', sha256: hash, revision: 'main' })[0], /never a branch name/);
  assert.match(problems({ kind: 'new', path: 'docs/note.md', sha256: hash })[0], /must not carry a sha256/);
  assert.match(problems({ kind: 'unknown', path: 'docs/note.md', reason: 'x', sha256: hash })[0], /must not claim/);
  assert.match(problems({ kind: 'unknown', path: 'docs/note.md', reason: 'x', revision })[0], /must not claim/);
  assert.match(problems({ kind: 'unknown', path: 'docs/note.md', reason: ' ' })[0], /needs a reason/);
  assert.match(problems({ kind: 'latest', path: 'docs/note.md' })[0], /file, new, or unknown/);
  for (const badPath of ['', '/docs/note.md', 'C:/docs/note.md', 'docs/../note.md', undefined]) {
    assert.match(problems({ kind: 'new', path: badPath })[0], /repository-relative path/, String(badPath));
  }
});
