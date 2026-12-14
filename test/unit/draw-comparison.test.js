'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { createHash } = require('node:crypto');
const { loadReceiptExample, loadIncorrectReceiptProposal } = require('../fixtures/draw-fixtures.js');
const comparison = require('../../src/webview/draw-comparison.js');
const reader = require('../../src/webview/draw-note.js');

function fixture() {
  const example = loadReceiptExample();
  return {
    ...example,
    expectedBase: example.expectedChanges.base,
    observedBase: { ...example.expectedChanges.base },
  };
}

function replace(source, before, after) {
  assert.ok(source.includes(before), `Fixture anchor missing: ${before}`);
  return source.replace(before, after);
}

test('receipt comparison names actual connections separately from author context', () => {
  const input = fixture();
  assert.equal(input.expectedBase.sha256, `sha256:${createHash('sha256').update(input.baseSource).digest('hex')}`);
  const original = JSON.stringify(input);
  const result = comparison.compareNotes(input);
  assert.equal(result.status, 'current');
  assert.equal(result.changeStatus, 'changed');
  for (const group of ['nodes', 'edges']) {
    for (const kind of ['added', 'removed', 'relabeled']) {
      assert.deepEqual(result.changes[group][kind], input.expectedChanges[group][kind]);
    }
  }
  assert.deepEqual(result.changes.statements.map((item) => item.field), input.expectedChanges.statementsChanged);
  assert.deepEqual(result.context.unchangedEdges, input.expectedChanges.statedUnchanged.edges);
  assert.equal(result.context.statedUnchanged, reader.parseNote(input.proposedSource).unchanged);
  assert.deepEqual(JSON.parse(JSON.stringify(result)), result);
  assert.equal(JSON.stringify(input), original);
  const text = comparison.renderComparisonText(result);
  assert.match(text, /Connection removed: checkout --> mailer/);
  assert.match(text, /Connection added: receipt_worker --> mailer/);
  assert.match(text, /Connection unchanged: checkout --> payments/);
  assert.match(text, /author context, not verified/);
  assert.match(text, /not proof that the design matches code/);
});

test('incorrect payment path is detected despite prose claiming a non-change', () => {
  const input = fixture();
  const incorrect = loadIncorrectReceiptProposal();
  const result = comparison.compareNotes({ ...input, proposedSource: incorrect.source });
  const byIdentity = (items) => [...items].sort((a, b) => {
    const key = (item) => item.id || `${item.from}\u0000${item.to}`;
    return key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0;
  });
  for (const group of ['nodes', 'edges']) {
    for (const kind of ['added', 'removed', 'relabeled']) {
      assert.deepEqual(result.changes[group][kind], byIdentity(incorrect.actualChanges[group][kind]));
    }
  }
  assert.deepEqual(result.context.unchangedEdges, []);
  assert.match(comparison.renderComparisonText(result), /Connection removed: checkout --> payments/);
});

test('stable IDs and directed pairs retain identity when labels change', () => {
  const input = fixture();
  const proposedSource = replace(replace(input.baseSource, 'Checkout service', 'Checkout API'), 'send receipt', 'send email');
  const result = comparison.compareNotes({ ...input, proposedSource });
  assert.deepEqual(result.changes.nodes.relabeled, [
    { id: 'checkout', label: 'Checkout API', before: 'Checkout service', after: 'Checkout API' },
  ]);
  assert.deepEqual(result.changes.edges.relabeled, [
    { from: 'checkout', to: 'mailer', label: 'send email', before: 'send receipt', after: 'send email' },
  ]);
  assert.deepEqual(result.changes.edges.added, []);
  assert.deepEqual(result.changes.edges.removed, []);
  assert.match(comparison.renderComparisonText(result), /Connection relabeled: checkout --> mailer/);
  assert.match(comparison.renderComparisonText(result), /Node relabeled: checkout/);
  const reversed = replace(input.baseSource, 'checkout -->|"send receipt"| mailer', 'mailer -->|"send receipt"| checkout');
  const directed = comparison.compareNotes({ ...input, proposedSource: reversed });
  assert.equal(directed.changes.edges.added[0].from, 'mailer');
  assert.equal(directed.changes.edges.removed[0].from, 'checkout');
});

test('source order, blank lines, line endings and layout direction are not architecture edits', () => {
  const input = fixture();
  const graph = reader.parseNote(input.baseSource).flow.graph;
  const source = reader.replaceFlow(input.baseSource, { ...graph, direction: 'TB', nodes: [...graph.nodes].reverse(), edges: [...graph.edges].reverse() });
  const result = comparison.compareNotes({ ...input, proposedSource: source.replace('flowchart TB\n', 'flowchart TB\n\n').replaceAll('\n', '\r\n') });
  assert.equal(result.changeStatus, 'unchanged');
  assert.deepEqual(result.changes.statements, []);
  assert.match(comparison.renderComparisonText(result), /Changes: unchanged/);
  const reorderedProposal = reader.replaceFlow(input.proposedSource, {
    ...reader.parseNote(input.proposedSource).flow.graph,
    nodes: [...reader.parseNote(input.proposedSource).flow.graph.nodes].reverse(),
    edges: [...reader.parseNote(input.proposedSource).flow.graph.edges].reverse(),
  });
  assert.deepEqual(comparison.compareNotes({ ...input, proposedSource: reorderedProposal }).changes,
    comparison.compareNotes(input).changes);
});

test('changed bytes, path, kind or full revision mark an otherwise valid comparison stale', () => {
  const input = fixture();
  for (const observedBase of [
    { ...input.observedBase, sha256: `sha256:${'0'.repeat(64)}` },
    { ...input.observedBase, path: 'other.md' },
    { kind: 'new', path: input.expectedBase.path },
    { ...input.observedBase, revision: 'b'.repeat(40) },
  ]) {
    const result = comparison.compareNotes({ ...input, expectedBase: { ...input.expectedBase, revision: 'a'.repeat(40) }, observedBase });
    assert.equal(result.status, 'stale');
    assert.equal(result.base.status, 'stale');
    assert.ok(result.changes);
    assert.match(comparison.renderComparisonText(result), /Base: stale/);
  }
});

test('absent observations or revisions are unverified, never current', () => {
  const input = fixture();
  for (const observedBase of [null, { kind: 'unknown', path: 'note.md', reason: 'Target is unreadable' }]) {
    const result = comparison.compareNotes({ ...input, observedBase });
    assert.equal(result.status, 'unverified');
    assert.ok(result.changes);
    assert.match(comparison.renderComparisonText(result), /Base: unverified/);
  }
  const expectedBase = { ...input.expectedBase, revision: 'a'.repeat(40) };
  assert.equal(comparison.compareNotes({ ...input, expectedBase }).status, 'unverified');
  assert.equal(comparison.compareNotes({ ...input, expectedBase, observedBase: expectedBase }).status, 'current');
});

test('no selected or unreadable baseline never becomes an empty graph', () => {
  const input = fixture();
  for (const expectedBase of [null, { kind: 'unknown', path: 'note.md', reason: 'No selection' }]) {
    const result = comparison.compareNotes({ ...input, expectedBase });
    assert.equal(result.status, 'unverified');
    assert.equal(result.changes, null);
    assert.equal(result.changeStatus, 'unavailable');
  }
  const result = comparison.compareNotes({ ...input, baseSource: null });
  assert.equal(result.status, 'unverified');
  assert.equal(result.base.status, 'unverified');
  assert.equal(result.changes, null);
  assert.ok(result.diagnostics.some((item) => item.code === 'base-unavailable'));
});

test('only an explicitly confirmed new file can have an empty baseline', () => {
  const input = fixture();
  const reference = { kind: 'new', path: 'design/note.md' };
  const result = comparison.compareNotes({ proposedSource: input.proposedSource, expectedBase: reference, observedBase: reference });
  assert.equal(result.status, 'current');
  assert.equal(result.changes.nodes.added.length, 5);
  assert.equal(result.changes.edges.added.length, 4);
  assert.equal(result.changes.statements.length, 4);
  assert.equal(comparison.compareNotes({ ...input, expectedBase: reference, observedBase: reference }).status, 'invalid');
  const unverified = comparison.compareNotes({ proposedSource: input.proposedSource, expectedBase: reference });
  assert.equal(unverified.status, 'unverified');
});

test('malformed, dangling, duplicate and unsupported notes block partial comparison without rewriting input', () => {
  const input = fixture();
  const variants = [
    [replace(input.baseSource, '## Reason', '## Missing'), 'invalid', 'missing-section'],
    [replace(input.baseSource, '    checkout["Checkout service"]', '    checkout["Checkout service"]\n    checkout["Duplicate"]'), 'invalid', 'duplicate-node'],
    [replace(input.baseSource, 'send receipt"| mailer', 'send receipt"| absent'), 'invalid', 'undeclared-node'],
    [replace(input.baseSource, 'flowchart LR', 'sequenceDiagram'), 'unsupported', 'unsupported-diagram-type'],
    [replace(input.baseSource, 'flowchart LR', '%%{init: {}}%%\nflowchart LR'), 'unsupported', 'diagram-configuration'],
    [replace(input.baseSource, '```mermaid', '```mermaid\n---'), 'unsupported', 'diagram-configuration'],
    [replace(input.baseSource, '    checkout -->|"send receipt"| mailer', '    checkout -->|"send receipt"| mailer\n    checkout --> mailer'), 'unsupported', 'parallel-edges'],
    ['x'.repeat(comparison.MAX_NOTE_LENGTH + 1), 'invalid', 'note-too-large'],
    [42, 'invalid', 'not-a-string'],
  ];
  for (const [source, status, code] of variants) {
    for (const side of ['baseSource', 'proposedSource']) {
      const args = { ...input, [side]: source };
      const result = comparison.compareNotes(args);
      assert.equal(result.status, status, `${side}: ${code}`);
      assert.equal(result.changes, null);
      assert.ok(result.diagnostics.some((item) => item.code === code));
      assert.equal(args[side], source);
    }
  }
  assert.equal(comparison.compareNotes().status, 'invalid');
});

test('invalid reference shapes are diagnostics, not trusted identities', () => {
  const input = fixture();
  for (const reference of [{}, { ...input.expectedBase, sha256: 'bad' }, 'file']) {
    for (const side of ['expectedBase', 'observedBase']) {
      const result = comparison.compareNotes({ ...input, [side]: reference });
      assert.equal(result.status, 'invalid');
      assert.equal(result.changes, null);
      assert.equal(result.diagnostics[0].code, 'invalid-base-reference');
    }
  }
});

test('adding or removing an edge label is a relabel, not a topology change', () => {
  const input = fixture();
  const noLabel = replace(input.baseSource, '-->|"send receipt"|', '-->');
  const removed = comparison.compareNotes({ ...input, proposedSource: noLabel });
  assert.equal(removed.changes.edges.relabeled[0].after, null);
  const added = comparison.compareNotes({ ...input, baseSource: noLabel, proposedSource: input.baseSource });
  assert.equal(added.changes.edges.relabeled[0].before, null);
});

test('removing a node names it and its removed connections without inventing edits to retained nodes', () => {
  const input = fixture();
  const graph = reader.parseNote(input.baseSource).flow.graph;
  const proposedSource = reader.replaceFlow(input.baseSource, {
    ...graph,
    nodes: graph.nodes.filter((node) => node.id !== 'mailer'),
    edges: graph.edges.filter((edge) => edge.to !== 'mailer'),
  });
  const result = comparison.compareNotes({ ...input, proposedSource });
  assert.deepEqual(result.changes.nodes.removed, [{ id: 'mailer', label: 'Receipt mailer' }]);
  assert.deepEqual(result.changes.nodes.added, []);
  assert.deepEqual(result.changes.nodes.relabeled, []);
  assert.match(comparison.renderComparisonText(result), /Node removed: mailer/);
});

test('the exact source-size bound is accepted while larger notes receive a visible error', () => {
  const input = fixture();
  const source = input.proposedSource + ' '.repeat(comparison.MAX_NOTE_LENGTH - input.proposedSource.length);
  assert.equal(comparison.compareNotes({ ...input, proposedSource: source }).status, 'current');
  const result = comparison.compareNotes({ ...input, proposedSource: source + ' ' });
  assert.equal(result.status, 'invalid');
  assert.match(comparison.renderComparisonText(result), /note-too-large/);
});

test('the shared host view receives only plain text and replaces an existing review', () => {
  const result = comparison.compareNotes(fixture());
  const attributes = {};
  const element = {
    style: {},
    setAttribute: (name, value) => { attributes[name] = value; },
  };
  let children = ['old review'];
  const container = {
    ownerDocument: {
      createElement: (tag) => {
        assert.equal(tag, 'pre', 'Reviews must use a plain-text container, never active note markup.');
        return element;
      },
    },
    replaceChildren: (...items) => { children = items; },
  };
  assert.equal(comparison.renderComparison(container, result), element);
  assert.deepEqual(children, [element]);
  assert.equal(element.textContent, comparison.renderComparisonText(result));
  assert.equal(element.tabIndex, 0);
  assert.equal(attributes['aria-label'], 'Draw proposal comparison');
});
