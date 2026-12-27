const assert = require('node:assert/strict');
const test = require('node:test');
const model = require('../../src/webview/board-model.js');
const { CONFIG, EMPTY_BOARD, HISTORY, boardWith } = require('../fixtures/board-fixtures.js');

test('board trouble names the file and explains every known read failure without exposing its raw message', () => {
  const badBoard = boardWith('- [ ] AO-001 — A ticket · P2 · area:internal\n  - **Description:** Needs four spaces.');
  const badHistory = `${HISTORY}    {broken}\n`;
  const failures = [
    [EMPTY_BOARD.replace(/## [^\n]+/g, ''), CONFIG, HISTORY, 'BOARD.md', /columns/],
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

test('details need four spaces and the documented adjacent ticket example is valid', () => {
  const source = boardWith('- [ ] AO-001 — First · P2 · area:internal\n  - **Description:** First.\n\n- [ ] AO-002 — Second · P2 · area:internal');
  assert.throws(() => model.validateBundleSources(source, CONFIG, HISTORY), /four spaces/);
  assert.doesNotThrow(() => model.validateBundleSources(source.replace('  - **Description:**', '    - **Description:**'), CONFIG, HISTORY));
});
