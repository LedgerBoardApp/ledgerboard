const assert = require('node:assert/strict');
const test = require('node:test');
const model = require('../../src/webview/board-model.js');
const { CONFIG, EMPTY_BOARD, HISTORY, boardWith } = require('../fixtures/board-fixtures.js');

test('board trouble names the file and explains every known read failure without exposing its raw message', () => {
  const badBoard = boardWith('- [ ] AO-001 — A ticket · P2 · area:internal\n  - **Description:** Needs four spaces.');
  const badHistory = `${HISTORY}    {broken}\n`;
  const failures = [
    [EMPTY_BOARD.replace(/## [^\n]+/g, ''), CONFIG, HISTORY, 'BOARD.md', /at least one|## Next/],
    [boardWith('- [ ] AO-001 — A ticket · P2 · area:missing'), CONFIG, HISTORY, 'BOARD.md', /label/],
    [boardWith('- [ ] AO-001 — A ticket · P2 · area:internal\n    - **Assignee:** missing'), CONFIG, HISTORY, 'BOARD.md', /person/],
    [EMPTY_BOARD, CONFIG.replace('"version":1', '"version":2'), HISTORY, 'KANBAN-CONFIG.md', /newer|version/i],
    [EMPTY_BOARD, CONFIG.replace('"version":1', 'version:1'), HISTORY, 'KANBAN-CONFIG.md', /columns|people/i],
    [EMPTY_BOARD, CONFIG, badHistory, 'KANBAN-HISTORY.md', /history/i],
    [badBoard, CONFIG, HISTORY, 'BOARD.md', /four spaces/],
  ];
  for (const [board, config, history, file, copy] of failures) {
    assert.throws(() => model.validateBundleSources(board, config, history), (error) => {
      const trouble = model.boardTrouble(error, { boardSource: board, configSource: config, historySource: history });
      assert.equal(trouble.file, file);
      assert.match(trouble.copy, copy);
      assert.doesNotMatch(trouble.copy, /bundle format|configuration:|Invalid history JSON|must stay on one physical line/i);
      assert.equal(trouble.technical, error.message);
      return true;
    });
  }
  const failure = (() => { try { model.validateBundleSources(badBoard, CONFIG, HISTORY); } catch (error) { return error; } })();
  const trouble = model.boardTrouble(failure, { boardSource: badBoard, configSource: CONFIG, historySource: HISTORY });
  assert.equal(trouble.line, badBoard.split('\n').findIndex((line) => line.includes('Needs four')) + 1);
  assert.equal(trouble.text, '  - **Description:** Needs four spaces.');
});

test('Git conflicts are named first, but history markers are harmless', () => {
  const board = boardWith('- [ ] AO-001 — A ticket · P2 · area:internal');
  const conflict = board.replace('## Inbox', '<<<<<<< ours\n## Inbox');
  assert.throws(() => model.validateBundleSources(conflict, CONFIG, HISTORY), (error) => {
    const trouble = model.boardTrouble(error, { boardSource: conflict });
    assert.equal(trouble.file, 'BOARD.md');
    assert.equal(trouble.line, conflict.split('\n').findIndex((line) => line.startsWith('<<<<<<<')) + 1);
    assert.match(trouble.copy, /Keep the lines you want/);
    assert.equal(trouble.canNormalize, false);
    return true;
  });
  const config = CONFIG.replace('```json', '<<<<<<< ours\n```json');
  assert.throws(() => model.validateBundleSources(board, config, HISTORY), (error) => {
    assert.equal(model.boardTrouble(error, { configSource: config }).file, 'KANBAN-CONFIG.md');
    return true;
  });
  assert.doesNotThrow(() => model.validateBundleSources(board, CONFIG, `${HISTORY}<<<<<<< ours\n=======\n>>>>>>> theirs\n`));
});

test('repeated fields cannot silently lose text to Normalize', () => {
  const board = boardWith('- [ ] AO-001 — A ticket · P2 · area:internal\n    - **Description:** Keep the first.\n    - **Description:** Keep the second.');
  assert.throws(() => model.validateBundleSources(board, CONFIG, HISTORY), (error) => {
    assert.equal(error.canNormalize, false);
    assert.equal(error.field, 'description');
    assert.equal(error.line, board.split('\n').findIndex((line) => line.includes('Keep the second')) + 1);
    const trouble = model.boardTrouble(error, { boardSource: board });
    assert.match(trouble.copy, /AO-001 has two descriptions/);
    assert.match(trouble.text, /Keep the second/);
    return true;
  });
  assert.throws(() => model.normalizeBoardSource(board), /duplicate|two descriptions/);
});

test('settings failures retain physical lines and missing references name their ticket and field', () => {
  const board = boardWith('- [ ] AO-001 — A ticket · P2 · area:garden');
  assert.throws(() => model.validateBundleSources(board, CONFIG, HISTORY), (error) => {
    assert.match(model.boardTrouble(error, { boardSource: board }).copy, /AO-001 uses the label garden/);
    return true;
  });
  const person = boardWith('- [ ] AO-001 — A ticket · P2 · area:internal\n    - **Assignee:** mia');
  assert.throws(() => model.validateBundleSources(person, CONFIG, HISTORY), (error) => {
    const trouble = model.boardTrouble(error, { boardSource: person });
    assert.match(trouble.copy, /AO-001 names the person mia/);
    assert.equal(trouble.text, '    - **Assignee:** mia');
    return true;
  });
  const pretty = `# Config\n\n\`\`\`json\n${JSON.stringify(model.parseConfig(CONFIG), null, 2)}\n\`\`\`\n`;
  const invalid = pretty.replace('"version": 1', 'version: 1');
  assert.throws(() => model.validateBundleSources(EMPTY_BOARD, invalid, HISTORY), (error) => {
    const trouble = model.boardTrouble(error, { configSource: invalid });
    assert.equal(trouble.line, invalid.split('\n').findIndex((line) => line.includes('version:')) + 1);
    return true;
  });
  const comma = pretty.replace('"version": 1,', '"version": 1');
  assert.throws(() => model.validateBundleSources(EMPTY_BOARD, comma, HISTORY), (error) => {
    const trouble = model.boardTrouble(error, { configSource: comma });
    assert.match(trouble.copy, /A comma is missing at the end of this line/);
    assert.match(trouble.text, /"version": 1/);
    return true;
  });
});

test('details need four spaces and the documented adjacent ticket example is valid', () => {
  const source = boardWith('- [ ] AO-001 — First · P2 · area:internal\n  - **Description:** First.\n\n- [ ] AO-002 — Second · P2 · area:internal');
  assert.throws(() => model.validateBundleSources(source, CONFIG, HISTORY), /four spaces/);
  assert.doesNotThrow(() => model.validateBundleSources(source.replace('  - **Description:**', '    - **Description:**'), CONFIG, HISTORY));
});
