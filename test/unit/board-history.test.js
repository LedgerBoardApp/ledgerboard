'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');

const model = require('../../src/webview/board-model.js');
const {
  CONFIG,
  HISTORY,
  boardWith,
  buildBoard,
  card,
} = require('../fixtures/board-fixtures.js');

const AT = '2026-01-01T00:00:00.000Z';
const BASE_EVENT = { at: AT, card: 'AO-001', event: 'created', to: 'inbox' };

function historyWith(...events) {
  return `${HISTORY}${events.map((event) => `    ${JSON.stringify(event)}\n`).join('')}`;
}

test('parseHistory rejects non-string input', () => {
  assert.throws(() => model.parseHistory(null), TypeError);
});

test('parseHistory reads only indented JSON lines and preserves order', () => {
  const source = historyWith(BASE_EVENT, { ...BASE_EVENT, card: 'AO-002' });
  const history = model.parseHistory(`${source}\nNarrative prose is ignored.\n`);

  assert.equal(history.events.length, 2);
  assert.deepEqual(history.events.map((event) => event.card), ['AO-001', 'AO-002']);
  assert.equal(history.newline, '\n');
});

test('parseHistory reports the offending line number for malformed JSON', () => {
  assert.throws(
    () => model.parseHistory(`${HISTORY}    {"at": }\n`),
    /Invalid history JSON on line 4/,
  );
});

test('parseHistory rejects unsupported event types', () => {
  assert.throws(
    () => model.parseHistory(historyWith({ ...BASE_EVENT, event: 'archived' })),
    /unsupported type/,
  );
});

test('parseHistory rejects malformed timestamps and card identifiers', () => {
  assert.throws(() => model.parseHistory(historyWith({ ...BASE_EVENT, at: 'yesterday' })), /ISO timestamp/);
  assert.throws(() => model.parseHistory(historyWith({ ...BASE_EVENT, card: 'XX-1' })), /requires a card ID/);
  assert.throws(() => model.appendHistory(HISTORY, [{ card: BASE_EVENT.card, event: 'created' }]), /requires an ISO timestamp/);
  assert.throws(() => model.appendHistory(HISTORY, [{ at: AT, event: 'created' }]), /requires a card ID/);
  assert.throws(() => model.appendHistory(HISTORY, [null]), /must be an object/);
});

test('parseHistory rejects invalid duplicate source metadata', () => {
  assert.throws(
    () => model.parseHistory(historyWith({ ...BASE_EVENT, duplicatedFrom: 'XX-1' })),
    /invalid duplicate source/,
  );
  assert.throws(
    () => model.parseHistory(historyWith({ ...BASE_EVENT, event: 'moved', duplicatedFrom: 'AO-002' })),
    /must be a creation/,
  );
  assert.throws(
    () => model.parseHistory(historyWith({ ...BASE_EVENT, duplicatedFrom: BASE_EVENT.card })),
    /invalid duplicate source/,
  );
});

test('parseHistory rejects malformed statuses, assignees, and actors', () => {
  assert.throws(() => model.parseHistory(historyWith({ ...BASE_EVENT, to: 'archive!' })), /invalid to status/);
  assert.throws(() => model.parseHistory(historyWith({ ...BASE_EVENT, from: 'archive!' })), /invalid from status/);
  assert.throws(() => model.parseHistory(historyWith({ ...BASE_EVENT, assignee: 'Not An Id' })), /invalid assignee/);
  assert.throws(() => model.parseHistory(historyWith({ ...BASE_EVENT, actor: '   ' })), /invalid actor/);
});

test('parseHistory preserves transitions to removed custom columns', () => {
  const history = model.parseHistory(historyWith({
    ...BASE_EVENT,
    from: 'release-follow-through',
    to: 'archive',
  }));

  assert.equal(history.events[0].from, 'release-follow-through');
  assert.equal(history.events[0].to, 'archive');
});

test('an assignment event must carry both the previous and the new assignee', () => {
  assert.throws(
    () => model.parseHistory(historyWith({
      at: AT,
      card: 'AO-001',
      event: 'updated',
      changes: ['assignee'],
      assignee: 'alex',
    })),
    /requires previousAssignee and assignee/,
  );
});

test('appendHistory is a no-op for an empty or missing event list', () => {
  assert.equal(model.appendHistory(HISTORY, []), HISTORY);
  assert.equal(model.appendHistory(HISTORY, undefined), HISTORY);
});

test('appendHistory only ever adds lines to the end of the file', () => {
  const first = model.appendHistory(HISTORY, [BASE_EVENT]);
  const second = model.appendHistory(first, [{ ...BASE_EVENT, card: 'AO-002' }]);

  assert.ok(second.startsWith(first), 'earlier history lines must never be rewritten');
  assert.ok(second.endsWith('\n'));
  assert.equal(model.parseHistory(second).events.length, 2);
});

test('appendHistory validates before writing anything', () => {
  assert.throws(
    () => model.appendHistory(HISTORY, [BASE_EVENT, { ...BASE_EVENT, event: 'archived' }]),
    /unsupported type/,
  );
});

test('appendHistory follows the existing newline convention', () => {
  const crlf = HISTORY.replace(/\n/g, '\r\n');
  const appended = model.appendHistory(crlf, [BASE_EVENT]);

  assert.ok(appended.endsWith('\r\n'));
  assert.equal(model.parseHistory(appended).events.length, 1);
});

test('appendHistory separates an existing nonempty last line without rewriting it', () => {
  const source = '# History\n\n## Events';
  const appended = model.appendHistory(source, [BASE_EVENT]);
  assert.equal(appended, `${source}\n    ${JSON.stringify(BASE_EVENT)}\n`);
  assert.deepEqual(model.parseHistory(appended).events, [BASE_EVENT]);
});

test('createBaselineEvents emits one baseline row per card', () => {
  const board = model.parseBoard(buildBoard({
    Inbox: card({ id: 'AO-001', title: 'First' }),
    Done: card({ id: 'AO-002', title: 'Second', done: true }),
  }));

  const events = model.createBaselineEvents(board, AT);
  assert.equal(events.length, 2);
  assert.ok(events.every((event) => event.event === 'baseline' && event.at === AT));
  assert.deepEqual(events.map((event) => event.to), ['inbox', 'done']);
  assert.equal(model.parseHistory(model.appendHistory(HISTORY, events)).events.length, 2);
});

test('diffBoardEvents detects creation, movement, updates, and deletion', () => {
  const before = model.parseBoard(buildBoard({
    Inbox: card({ id: 'AO-001', title: 'Original title' }),
    Next: card({ id: 'AO-002', title: 'Doomed' }),
  }));
  const after = model.parseBoard(buildBoard({
    Doing: card({ id: 'AO-001', title: 'Renamed', priority: 'P1' }),
    Next: card({ id: 'AO-003', title: 'Brand new' }),
  }));

  const events = model.diffBoardEvents(before, after, AT);
  const byType = new Map(events.map((event) => [event.event, event]));

  assert.deepEqual([...byType.keys()].sort(), ['created', 'deleted', 'moved', 'updated']);
  assert.equal(byType.get('moved').from, 'inbox');
  assert.equal(byType.get('moved').to, 'doing');
  assert.deepEqual(byType.get('updated').changes.slice().sort(), ['priority', 'title']);
  assert.equal(byType.get('deleted').card, 'AO-002');
  assert.equal(byType.get('created').card, 'AO-003');
  assert.equal(model.parseHistory(model.appendHistory(HISTORY, events)).events.length, events.length);
});

test('diffBoardEvents records the source of a duplicated card', () => {
  const before = model.parseBoard(boardWith(card({
    id: 'AO-001',
    title: 'Prepare the release',
    priority: 'P1',
    details: [['Assignee', 'alex-smith']],
  })));
  const after = model.parseBoard(model.serializeBoard(before));
  const duplicate = model.duplicateCard(after, 'AO-001');

  const [event] = model.diffBoardEvents(before, after, AT, {
    [duplicate.id]: 'AO-001',
  });

  assert.equal(event.event, 'created');
  assert.equal(event.card, duplicate.id);
  assert.equal(event.to, 'inbox');
  assert.equal(event.duplicatedFrom, 'AO-001');
  assert.equal(event.assignee, 'alex-smith');
  assert.doesNotThrow(() => model.appendHistory(HISTORY, [event]));
});

test('diffBoardEvents rejects invalid duplicate source maps', () => {
  const before = model.parseBoard(boardWith(card({ id: 'AO-001', title: 'Source' })));
  const after = model.parseBoard(model.serializeBoard(before));
  const duplicate = model.duplicateCard(after, 'AO-001');

  assert.throws(
    () => model.diffBoardEvents(before, after, AT, []),
    /must map duplicated card IDs to source card IDs/,
  );
  assert.throws(
    () => model.diffBoardEvents(before, after, AT, { invalid: 'AO-001' }),
    /must use valid card IDs/,
  );
  assert.throws(
    () => model.diffBoardEvents(before, after, AT, { [duplicate.id]: duplicate.id }),
    /cannot be its own source/,
  );
  assert.throws(
    () => model.diffBoardEvents(before, after, AT, { 'AO-001': duplicate.id }),
    /must identify a newly created card/,
  );
  assert.throws(
    () => model.diffBoardEvents(before, after, AT, { [duplicate.id]: 'AO-404' }),
    /source card was not found/,
  );
});

test('diffBoardEvents records an assignment with both sides of the change', () => {
  const before = model.parseBoard(boardWith(card({
    id: 'AO-001',
    title: 'Owned ticket',
    details: [['Assignee', 'alex-smith']],
  })));
  const after = model.parseBoard(boardWith(card({
    id: 'AO-001',
    title: 'Owned ticket',
    details: [['Assignee', 'jordan-lee']],
  })));

  const [event] = model.diffBoardEvents(before, after, AT);
  assert.deepEqual(event.changes, ['assignee']);
  assert.equal(event.previousAssignee, 'alex-smith');
  assert.equal(event.assignee, 'jordan-lee');
  assert.doesNotThrow(() => model.appendHistory(HISTORY, [event]));
});

test('diffBoardEvents records unassignment with an explicit null', () => {
  const before = model.parseBoard(boardWith(card({
    id: 'AO-001',
    title: 'Owned ticket',
    details: [['Assignee', 'alex-smith']],
  })));
  const after = model.parseBoard(boardWith(card({ id: 'AO-001', title: 'Owned ticket' })));

  const [event] = model.diffBoardEvents(before, after, AT);
  assert.equal(event.previousAssignee, 'alex-smith');
  assert.equal(event.assignee, null);
});

test('diffBoardEvents produces nothing for an unchanged board', () => {
  const source = boardWith(card({ id: 'AO-001', title: 'Stable' }));
  assert.deepEqual(model.diffBoardEvents(model.parseBoard(source), model.parseBoard(source), AT), []);
});

test('same-column moves record only the explicitly reordered ticket, including adjacent swaps', () => {
  const source = boardWith([
    card({ id: 'AO-001', title: 'First' }),
    card({ id: 'AO-002', title: 'Second' }),
  ].join('\n\n'));
  const before = model.parseBoard(source);
  for (const [ticket, index] of [['AO-001', 2], ['AO-002', 0]]) {
    const after = model.parseBoard(source);
    model.moveCard(after, ticket, 'inbox', index);
    const events = model.diffBoardEvents(before, after, AT);
    assert.deepEqual(events.map((event) => [event.card, event.event, event.from, event.to]),
      [[ticket, 'moved', 'inbox', 'inbox']]);
  }
  const after = model.parseBoard(source);
  model.moveCard(after, 'AO-001', 'inbox', 2);
  const reparsed = model.parseBoard(model.serializeBoard(after));
  const events = model.diffBoardEvents(before, reparsed, AT, undefined, new Map(), ['AO-001']);
  assert.deepEqual(events.map((event) => event.card), ['AO-001']);
  assert.equal(model.parseHistory(model.appendHistory(HISTORY, events)).warnings.length, 0);
});

test('same-column history ignores no-ops and index shifts from adding or deleting a ticket', () => {
  const source = boardWith([
    card({ id: 'AO-001', title: 'First' }),
    card({ id: 'AO-002', title: 'Second' }),
    card({ id: 'AO-003', title: 'Third' }),
  ].join('\n\n'));
  const before = model.parseBoard(source);
  const after = model.parseBoard(source);
  model.moveCard(after, 'AO-002', 'inbox', 1);
  model.moveCard(after, 'AO-003', 'inbox', 3);
  model.moveCard(after, 'AO-001', 'inbox', 0);
  assert.deepEqual(model.diffBoardEvents(before, after, AT), []);
  const added = model.parseBoard(source);
  added.columns[0].cards.unshift(model.createCard(added, { title: 'New' }));
  assert.deepEqual(model.diffBoardEvents(before, added, AT).map((event) => event.event), ['created']);
  const deleted = model.parseBoard(source);
  deleted.columns[0].cards.shift();
  assert.deepEqual(model.diffBoardEvents(before, deleted, AT).map((event) => event.event), ['deleted']);
});

test('an unmarked reorder infers a single moved ticket from stable neighbors', () => {
  const source = boardWith([
    card({ id: 'AO-001', title: 'First' }),
    card({ id: 'AO-002', title: 'Second' }),
    card({ id: 'AO-003', title: 'Third' }),
    card({ id: 'AO-004', title: 'Fourth' }),
  ].join('\n\n'));
  const before = model.parseBoard(source);
  const after = model.parseBoard(source);
  model.moveCard(after, 'AO-004', 'inbox', 0);
  const reparsed = model.parseBoard(model.serializeBoard(after));
  const events = model.diffBoardEvents(before, reparsed, AT);
  assert.deepEqual(events.map((event) => [event.card, event.from, event.to]), [['AO-004', 'inbox', 'inbox']]);
});

test('reorder metadata is validated and cannot be sent for a configuration-only save', () => {
  const source = boardWith(card({ id: 'AO-001', title: 'First' }));
  const board = model.parseBoard(source);
  assert.throws(() => model.diffBoardEvents(board, board, AT, undefined, undefined, 'AO-001'),
    /must contain valid card IDs/);
  assert.throws(() => model.diffBoardEvents(board, board, AT, undefined, undefined, ['invalid']),
    /must contain valid card IDs/);
  const base = { boardSource: source, configSource: CONFIG, historySource: HISTORY };
  assert.throws(() => model.planBundleSave({
    base, current: base, nextBoardSource: source, nextConfigSource: CONFIG,
    saveBoard: false, saveConfig: true, reorderedCardIds: ['AO-001'], at: AT,
  }), /requires a board save/);
});

test('a local board draft can reorder tickets without losing its default bundle behavior', () => {
  const draft = model.createDraftBundle();
  const board = model.parseBoard(draft.boardSource);
  board.columns[0].cards.push(model.createCard(board, { title: 'First', area: 'general' }));
  board.columns[0].cards.push(model.createCard(board, { title: 'Second', area: 'general' }));
  const before = model.parseBoard(model.serializeBoard(board));
  const after = model.parseBoard(model.serializeBoard(board));
  model.moveCard(after, 'AO-002', 'inbox', 0);

  const events = model.diffBoardEvents(before, after, AT);
  assert.deepEqual(events.map((event) => [event.card, event.event, event.from, event.to]),
    [['AO-002', 'moved', 'inbox', 'inbox']]);
  assert.doesNotThrow(() => model.validateBundleSources(
    model.serializeBoard(after), draft.configSource, model.appendHistory(draft.historySource, events),
  ));
  assert.equal(model.parseConfig(draft.configSource).entities[0].id, 'general');
});

test('parseConfig requires a fenced JSON block', () => {
  assert.throws(() => model.parseConfig('# No config here'), /must contain one fenced JSON block/);
  assert.throws(() => model.parseConfig(undefined), TypeError);
});

test('parseConfig reports malformed label imports without changing ticket references', () => {
  const malformed = '```json\n' + JSON.stringify({
    workspace: { name: 'Malformed labels' },
    entities: [null],
  }) + '\n```\n';
  const missing = '```json\n' + JSON.stringify({
    workspace: { name: 'Missing labels' },
  }) + '\n```\n';

  assert.throws(() => model.parseConfig(malformed), /Invalid label entry/);
  assert.throws(() => model.parseConfig(missing), /requires the stable entities array used to store labels/);
});

test('parseConfig migrates a legacy customers array to the stable entities field', () => {
  const legacy = '```json\n' + JSON.stringify({
    workspace: { name: 'Legacy' },
    customers: [{ id: 'meta', name: 'Meta', color: '#3b82f6' }],
  }) + '\n```\n';

  const config = model.parseConfig(legacy);
  assert.equal(config.entities.length, 1);
  assert.deepEqual(config.people, []);
  assert.equal(config.customers, undefined);
});

test('legacy label imports reject names that differ only by case and whitespace', () => {
  const legacy = '```json\n' + JSON.stringify({
    workspace: { name: 'Legacy' },
    customers: [
      { id: 'planning', name: 'Planning', color: '#3b82f6' },
      { id: 'delivery', name: '  planning  ', color: '#7257b5' },
    ],
  }) + '\n```\n';

  assert.throws(
    () => model.parseConfig(legacy),
    /Duplicate label name "planning".*Rename one label in KANBAN-CONFIG\.md while keeping label IDs unchanged/,
  );
});

test('validateConfig enforces identifier, name, and colour shapes', () => {
  const base = model.parseConfig(CONFIG);

  assert.throws(() => model.validateConfig(null), /must be an object/);
  assert.throws(() => model.validateConfig({ entities: [], people: [] }), /requires workspace.name/);
  assert.throws(() => model.validateConfig({ ...base, entities: undefined }), /stable entities array used to store labels/);
  assert.throws(() => model.validateConfig({ ...base, people: undefined }), /requires a people array/);
  assert.throws(
    () => model.validateConfig({ ...base, entities: [{ id: 'Bad Id', color: '#ffffff' }] }),
    /Invalid label ID/,
  );
  assert.throws(
    () => model.validateConfig({
      ...base,
      entities: [
        { id: 'meta', name: 'Meta', color: '#ffffff' },
        { id: 'meta', name: 'Meta duplicate', color: '#ffffff' },
      ],
    }),
    /Label ID "meta" is used by more than one label/,
  );
  assert.throws(
    () => model.validateConfig({ ...base, entities: [{ id: 'meta', name: '  ', color: '#ffffff' }] }),
    /Label names cannot be blank/,
  );
  assert.throws(
    () => model.validateConfig({ ...base, entities: [{ id: 'meta', name: 'Meta', color: 'blue' }] }),
    /Invalid color/,
  );
  assert.throws(
    () => model.validateConfig({ ...base, people: [{ id: 'alex', name: '  ', color: '#ffffff' }] }),
    /Invalid name for alex/,
  );
});

test('serializeConfig replaces an existing block and creates a missing one', () => {
  const config = model.parseConfig(CONFIG);
  config.workspace.name = 'Renamed workspace';

  const replaced = model.serializeConfig(CONFIG, config);
  assert.equal(model.parseConfig(replaced).workspace.name, 'Renamed workspace');
  assert.equal(replaced.match(/```json/g).length, 1);

  const created = model.serializeConfig('# Kanban Configuration\n', config);
  assert.equal(model.parseConfig(created).workspace.name, 'Renamed workspace');
  assert.throws(() => model.serializeConfig('', null), /Kanban configuration must be an object/);
});

test('createDefaultConfig produces a configuration that round trips', () => {
  const config = model.createDefaultConfig();
  assert.equal(model.validateConfig(config), true);
  assert.deepEqual(model.parseConfig(model.serializeConfig('', config)), config);
});

test('new drafts can capture a computer zone without changing the deterministic default', () => {
  assert.equal(model.createDefaultConfig().workspace.timezone, 'Etc/UTC');
  assert.equal(model.createDefaultConfig('Etc/GMT-13').workspace.timezone, 'Etc/GMT-13');
  const bundle = model.createDraftBundle({ timeZone: 'Etc/GMT-13' });
  assert.equal(model.parseConfig(bundle.configSource).workspace.timezone, 'Etc/GMT-13');
  assert.equal(model.parseConfig(model.createDraftBundle().configSource).workspace.timezone, 'Etc/UTC');
});

test('computerTimeZone reads the host zone and falls back to UTC when Intl omits it', (t) => {
  const hostZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  assert.equal(model.computerTimeZone(), hostZone || 'Etc/UTC');
  t.mock.method(Intl, 'DateTimeFormat', () => ({ resolvedOptions: () => ({}) }));
  assert.equal(model.computerTimeZone(), 'Etc/UTC');
});

test('validateBundleSources rejects cards referencing unknown labels', () => {
  const board = boardWith(card({ id: 'AO-001', title: 'Orphan', area: 'nonexistent' }));
  assert.throws(
    () => model.validateBundleSources(board, CONFIG, HISTORY),
    /Missing label configuration: nonexistent/,
  );
});
