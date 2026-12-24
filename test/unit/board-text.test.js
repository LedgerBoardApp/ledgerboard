const assert = require('node:assert/strict');
const test = require('node:test');
const model = require('../../src/webview/board-model.js');
const { CURRENT_CONFIG, HISTORY, boardWith, card } = require('../fixtures/board-fixtures.js');

const AT = '2026-04-03T12:00:00.000Z';
const names = ['workspace', 'boardTitle', 'person', 'label', 'column'];

function boardWithTicket(title = 'Original', description = '') {
  const board = model.parseBoard(boardWith(card({ id: 'AO-001', title: 'Original' })));
  board.columns[0].cards[0].title = title;
  board.columns[0].cards[0].detailValues.description = description;
  return board;
}

function configuration(values = {}) {
  const config = model.parseConfig(CURRENT_CONFIG);
  config.workspace.name = values.workspace ?? config.workspace.name;
  config.workspace.boardTitle = values.boardTitle ?? config.workspace.boardTitle;
  config.people[0].name = values.person ?? config.people[0].name;
  config.entities[0].name = values.label ?? config.entities[0].name;
  config.columns[0].name = values.column ?? config.columns[0].name;
  return config;
}

function textFields(config) {
  return {
    workspace: config.workspace.name,
    boardTitle: config.workspace.boardTitle,
    person: config.people[0].name,
    label: config.entities[0].name,
    column: config.columns[0].name,
  };
}

function boardValues(source) {
  const ticket = model.parseBoard(source).columns[0].cards[0];
  return { title: ticket.title, description: ticket.detailValues.description };
}

function tidy(value, field) {
  const lines = value.replace(/\r\n|[\r\n\u2028\u2029]/g, '\n').split('\n')
    .map((line) => line.replace(/^[ \t]+/, (prefix) => prefix.replace(/\t/g, '    ')).replace(/ +$/g, ''));
  return field === 'description' ? lines.join('\n').trim() : field === 'title'
    ? lines.join(' ').replace(/ +$/g, '') : lines.join(' ').trim();
}

function roundTrip(title, description, configValues) {
  const config = configuration(configValues);
  const board = model.reconfigureColumns(boardWithTicket(title, description), config.columns);
  const source = model.serializeBoard(board);
  const configSource = model.serializeConfig(CURRENT_CONFIG, config);
  const validation = model.validateBundleSources(source, configSource, HISTORY);
  assert.equal(validation.cardCount, 1);
  assert.equal(validation.bundleVersion, 1);
  assert.deepEqual(validation.diagnostics, []);
  assert.equal(model.serializeBoard(model.parseBoard(source)), source);
  assert.equal(model.serializeConfig(configSource, model.parseConfig(configSource)), configSource);
  return { source, configSource, board, config: model.parseConfig(configSource) };
}

const awkward = [
  ['nested list', '  - Child\n    - Grandchild\n\t- Tab child'],
  ['divider', 'Before\n---\nAfter'],
  ['fenced code', 'Before\n```js\nconst a = 1;\n```\nAfter'],
  ['escaped markers', '\\---\n\\\\---\n\\```\n\\\\```\n--- text\n```text'],
  ['Unicode separators', 'A\u2028\tB\u2029C\r\nD\rE'],
  ['comment and column markers', '<!-- empty -->\n## Next\n## Fake <!-- ledgerboard-column:fake -->'],
  ['checkbox and detail labels', '- [ ] AO-009 — Fake · P1 · area:internal\n- **Assignee:** someone\n- **Description:** label'],
  ['empty lines', '\n\nFirst\n\nLast\n\n'],
  ['spaces and tabs', '  First  \n \tSecond\tinside  \n\t\tThird'],
  ['literal and encoded NBSP', '\u00a0literal\n\\u00a0\n\\\\u00a0\n  \u00a0mixed'],
  ['emoji and RTL', '🧪 אבג العربية\nעברית 😀'],
  ['replacement patterns', '$$ $& $\' $`'],
  ['backslashes', '\\plain\n\\\\plain\n\\u0060\n\\\\u00a0'],
];

test('ticket text round-trips through the model and remains a valid v1 bundle', () => {
  assert.equal(model.normalizeText(undefined), '');
  for (const [name, text] of awkward) {
    const expected = tidy(text, 'description');
    const result = roundTrip(text, text);
    assert.equal(boardValues(result.source).title, tidy(text, 'title'), name);
    assert.equal(boardValues(result.source).description, expected, name);
  }
  assert.equal(boardValues(roundTrip('  Title\tinside  ', '').source).title, '  Title\tinside');
  const title = '  Title · P1 · area:other\u2028Second\u2029Third  ';
  const result = roundTrip(title, 'Details');
  assert.equal(boardValues(result.source).title, '  Title · P1 · area:other Second Third');
  assert.ok(!result.source.includes('\u2028') && !result.source.includes('\u2029'));
});

test('all configured names round-trip replacement patterns, ticks and leading whitespace', () => {
  for (const value of [
    'Budget $$', 'Budget $&', "Budget $'", 'Budget $`',
    '```json```',     '  Leading  ', '\tTabbed', 'A\u2028B\u2029C', '🧪 אבג', '\u00a0Name\u00a0',
    'Back\\slash', 'literal \\u00a0', '---', '\\---', '  - Child', '## Next', '- [ ] AO-009',
    '- **Description:**',
  ]) {
    const expected = tidy(value, 'name');
    const values = Object.fromEntries(names.map((name) => [name, value]));
    const result = roundTrip('Title', 'Details', values);
    assert.deepEqual(textFields(result.config), Object.fromEntries(names.map((name) => [name, expected])));
    assert.equal(model.parseBoard(result.source).columns[0].label, expected);
    const fence = result.configSource.match(/```json\s*([\s\S]*?)```/i);
    assert.ok(fence && !fence[1].includes('```'), value);
  }
  for (const name of names.filter((item) => item !== 'column')) {
    const values = { [name]: '<!-- literal -->' };
    const result = roundTrip('Title', '', values);
    assert.equal(textFields(result.config)[name], '<!-- literal -->');
  }
  assert.throws(() => model.serializeConfig(CURRENT_CONFIG, configuration({ column: '<!-- marker -->' })),
    /Column names cannot include control characters or Markdown markers/);
});

test('only explicitly field-scoped ticket failures lead to a ticket', () => {
  assert.deepEqual(model.ticketTextIssue(new Error('Description for AO-001 must use exactly six spaces.')),
    { ticketId: 'AO-001', field: 'description' });
  assert.deepEqual(model.ticketTextIssue(new Error('AO-002: Person must stay on one physical line.')),
    { ticketId: 'AO-002', field: 'assignee' });
  assert.deepEqual(model.ticketTextIssue({ ticketId: 'AO-003', field: 'priority' }),
    { ticketId: 'AO-003', field: 'priority' });
  assert.deepEqual(model.ticketTextIssue({ card: 'AO-004', field: 'area' }),
    { ticketId: 'AO-004', field: 'area' });
  assert.equal(model.ticketTextIssue({ ticketId: 'AO-005', field: 'unknown' }), null);
  assert.equal(model.ticketTextIssue({ ticketId: 'AO-005', field: 'constructor' }), null);
  assert.equal(model.ticketTextIssue(null), null);
  const board = boardWithTicket('Title');
  board.columns[0].cards[0].checked = true;
  assert.throws(() => model.validateBoard(board), (error) => {
    assert.deepEqual(model.ticketTextIssue(error), { ticketId: 'AO-001', field: 'column' });
    return true;
  });
  assert.equal(model.ticketTextIssue(new Error('Storage failed while saving AO-001.')), null);
  assert.equal(model.ticketTextIssue(new Error('AO-002 could not be written to storage.')), null);
  assert.equal(model.ticketTextIssue({ ticketId: 'AO-003' }), null);
});

test('generated ticket and directory text is reversible and stable byte-for-byte', () => {
  const fragments = [
    'word', '  ', '\t', '---', '```', '\\', '\\\\', '<!-- empty -->', '## Next',
    '- [ ] AO-009 — Fake · P2 · area:internal', '- **Assignee:** someone',
    '😀', 'אבג', '\n', '\n\n', '\u2028', '\u2029', '\u00a0', '$$', '$&', "$'", '$`',
  ];
  let seed = 0x51a7c0de;
  const seen = new Set();
  const pick = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return fragments[(seed >>> 8) % fragments.length];
  };
  for (let index = 0; index < 100; index += 1) {
    const pieces = Array.from({ length: 3 + index % 6 }, pick);
    pieces.forEach((piece) => seen.add(piece));
    const text = pieces.join(index % 2 ? '' : '\n');
    const description = `${index}\n${text}\nend`;
    const title = `Ticket ${index} ${pick()} ${pick()}`;
    const values = {};
    for (const name of names) {
      const pieces = Array.from({ length: 3 }, pick).filter((piece) => name !== 'column'
        || (!piece.includes('<!--') && !piece.includes('-->') && !piece.includes('\t') && piece.length < 15));
      values[name] = `Name ${index} ${pieces.join(' ')}`;
    }
    const result = roundTrip(title, description, values);
    assert.equal(boardValues(result.source).title, tidy(title, 'title'), `title ${index}`);
    assert.equal(boardValues(result.source).description, tidy(description, 'description'), `description ${index}`);
    assert.deepEqual(textFields(result.config), Object.fromEntries(names.map((name) => [name, tidy(values[name], 'name')])), `names ${index}`);
  }
  assert.deepEqual([...seen].sort(), [...fragments].sort());
});

test('the written escape form fits the released v1 rules without copying the old parser', () => {
  const board = boardWithTicket('Title', 'Start\n  - child\n---\n```js\ncode\n```');
  const source = model.serializeBoard(board);
  const config = configuration({ workspace: 'Budget $$ $&', label: '```label```' });
  const configSource = model.serializeConfig(CURRENT_CONFIG, config);
  assert.match(source, /      \u00a0\u00a0- child/);
  assert.match(source, /      \\---/);
  assert.match(source, /      \\```js/);
  assert.doesNotMatch(source, /^\s*```/m);
  assert.ok(source.split('\n').filter((line) => line.trim() === '---').every((line) => line === '---'));
  assert.ok(source.split('\n').filter((line) => line.startsWith('      ')).every((line) => line[6] !== ' '));
  assert.ok(configSource.includes('\\u0060\\u0060\\u0060label\\u0060\\u0060\\u0060'));
  assert.equal(JSON.parse(configSource.match(/```json\s*([\s\S]*?)```/i)[1]).version, 1);
  assert.equal(JSON.parse(configSource.match(/```json\s*([\s\S]*?)```/i)[1]).workspace.name, 'Budget $$ $&');
});

test('escaped markers still round-trip after a released editor trims Details and edits another ticket', () => {
  for (const value of ['\n\n\\---\n---\n```js\ncode\n```\n\n', '  \n\u00a0\n  - child\n\n  ', '\n\n---\nNext']) {
    const expected = tidy(value, 'description');
    const source = model.serializeBoard(boardWithTicket('First', value));
    const current = model.parseBoard(source);
    const second = model.createCard(current, { title: 'Second', area: 'internal' });
    current.columns[0].cards.push(second);
    const after = model.serializeBoard(current);
    const edited = after.replace('Second', 'Changed elsewhere');
    const lines = edited.split('\n');
    const start = lines.findIndex((line) => line.startsWith('    - **Description:**'));
    const description = [lines[start].slice('    - **Description:**'.length).trim()];
    for (const line of lines.slice(start + 1)) {
      if (!line.startsWith('      ')) break;
      description.push(line.slice(6));
    }
    assert.equal(description[0], expected.split('\n')[0]);
    assert.equal(boardValues(edited).description, expected);
    assert.equal(model.serializeBoard(model.parseBoard(edited)), edited);
  }
});

test('untouched boards preserve bytes while hand-written diagnostics and repairs stay distinct', () => {
  const ordinary = boardWith(card({ id: 'AO-001', title: 'First', details: [['Description', 'Raw   ']] }));
  assert.equal(model.serializeBoard(model.parseBoard(ordinary)), ordinary);
  assert.equal(model.analyzeBoardSource(ordinary).errors[0].code, 'noncanonical-formatting');
  assert.equal(model.normalizeBoardSource(ordinary).source, ordinary.replace('Raw   ', 'Raw'));
  const unsupported = boardWith(card({ id: 'AO-001', title: 'First', details: [['Custom', 'Preserved']] }));
  assert.equal(model.serializeBoard(model.parseBoard(unsupported)), unsupported);
  assert.equal(model.analyzeBoardSource(unsupported).warnings[0].code, 'unsupported-detail');
  const bad = boardWith(`${card({ id: 'AO-001', title: 'First', details: [['Description', 'Raw']] })}\n       nested`);
  assert.equal(model.analyzeBoardSource(bad).errors[0].code, 'description-continuation');
  assert.equal(model.analyzeBoardSource(bad).canNormalize, false);
  assert.equal(model.serializeBoard(model.parseBoard(bad)), bad);
  assert.throws(() => model.validateBundleSources(bad, CURRENT_CONFIG, HISTORY), (error) => {
    assert.equal(error.ticketId, 'AO-001');
    assert.equal(error.field, 'Description');
    assert.deepEqual(model.ticketTextIssue(error), { ticketId: 'AO-001', field: 'description' });
    return true;
  });
  const unsupportedContent = boardWith(`${card({ id: 'AO-001', title: 'First' })}\nplain text`);
  assert.throws(() => model.validateBundleSources(unsupportedContent, CURRENT_CONFIG, HISTORY), (error) => {
    assert.equal(error.ticketId, 'AO-001');
    assert.equal(error.field, undefined);
    assert.equal(model.ticketTextIssue(error), null);
    return true;
  });
  const separator = boardWith(`${card({ id: 'AO-001', title: 'First', details: [['Description', 'Raw']] })}\n      ---`);
  assert.equal(model.parseBoard(separator).columns[0].cards[0].detailValues.description, 'Raw');
  assert.equal(model.serializeBoard(model.parseBoard(separator)), separator);
  const board = model.parseBoard(ordinary);
  board.columns[0].cards[0].title = 'Changed';
  assert.ok(model.serializeBoard(board).includes('Raw   '));
});

test('saving and semantic merging preserve text and do not rewrite an untouched configuration', () => {
  const baseBoard = boardWith(card({ id: 'AO-001', title: 'Original' }));
  const base = { boardSource: baseBoard, configSource: CURRENT_CONFIG, historySource: HISTORY };
  const local = model.parseBoard(baseBoard);
  local.columns[0].cards[0].detailValues.description = 'Local\n  - child\n---\n```';
  const localSource = model.serializeBoard(local);
  const saved = model.planBundleSave({ current: base, base, nextBoardSource: localSource, saveBoard: true, at: AT });
  assert.equal(saved.bundle.configSource, CURRENT_CONFIG);
  assert.equal(boardValues(saved.bundle.boardSource).description, 'Local\n  - child\n---\n```');
  assert.equal(saved.events[0].changes[0], 'description');
  const external = model.parseBoard(baseBoard);
  external.columns[0].cards[0].title = 'External title';
  const merged = model.mergeBoardBundles({
    base, local: { ...base, boardSource: localSource },
    external: { ...base, boardSource: model.serializeBoard(external) },
  });
  assert.deepEqual(merged.conflicts, []);
  assert.deepEqual(boardValues(merged.bundle.boardSource), {
    title: 'External title', description: 'Local\n  - child\n---\n```',
  });
  assert.equal(merged.bundle.configSource, CURRENT_CONFIG);
});
