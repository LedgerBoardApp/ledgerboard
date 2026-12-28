const assert = require('node:assert/strict');
const test = require('node:test');
const model = require('../../src/webview/board-model.js');
const { CONFIG, CURRENT_CONFIG, EMPTY_BOARD, HISTORY, boardWith } = require('../fixtures/board-fixtures.js');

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

test('unreadable files explain what to check without exposing an operating-system message', () => {
  for (const file of ['BOARD.md', 'KANBAN-CONFIG.md', 'KANBAN-HISTORY.md']) {
    const trouble = model.boardTrouble({ fileName: file, message: `Cannot read ${file}` });
    assert.equal(trouble.title, `${file} could not be read`);
    assert.equal(trouble.copy, 'Check that the file is still there and that you can read it, then try again. Nothing was changed.');
  }
});

test('missing files describe only the files known to remain and list the other missing files', () => {
  const folderFiles = (found) => ['BOARD.md', 'KANBAN-CONFIG.md', 'KANBAN-HISTORY.md']
    .map((name) => ({ name, found: found.includes(name) }));
  const one = model.boardTrouble({ code: 'missing-bundle-file', fileName: 'BOARD.md', folderFiles: folderFiles(['KANBAN-CONFIG.md', 'KANBAN-HISTORY.md']) });
  assert.match(one.copy, /The other files in the folder are still there/);
  const two = model.boardTrouble({ code: 'missing-bundle-file', fileName: 'KANBAN-CONFIG.md', folderFiles: folderFiles(['BOARD.md']) });
  assert.match(two.copy, /KANBAN-HISTORY\.md is also missing/);
  assert.doesNotMatch(two.copy, /other files/);
  const all = model.boardTrouble({ code: 'missing-bundle-file', fileName: 'BOARD.md', folderFiles: folderFiles([]) });
  assert.match(all.copy, /KANBAN-CONFIG\.md and KANBAN-HISTORY\.md are also missing/);
  assert.doesNotMatch(all.copy, /other files/);
  assert.doesNotMatch(model.boardTrouble({ code: 'missing-bundle-file', fileName: 'BOARD.md', folderFiles: [] }).copy, /other files/);
  assert.equal(model.boardTrouble({ code: 'missing-bundle-file' }).file, 'BOARD.md');
  assert.equal(model.boardTrouble({ code: 'missing-bundle-file', fileName: 'BOARD.md', folderName: 'garden' }).title, 'BOARD.md is missing from garden');
  assert.match(model.boardTrouble({ code: 'missing-bundle-file', fileName: 'KANBAN-HISTORY.md' }).copy, /record of changes/);
  const imported = model.boardTrouble(new Error('The imported bundle is missing BOARD.md, KANBAN-CONFIG.md, KANBAN-HISTORY.md.'));
  assert.doesNotMatch(imported.copy, /other files/);
  assert.match(imported.copy, /KANBAN-CONFIG\.md and KANBAN-HISTORY\.md are also missing/);
  assert.match(model.boardTrouble('KANBAN-CONFIG.md could not find.').copy, /columns, people and labels/);
});

test('invalid imports name the repeated file and explain what to choose', () => {
  const repeated = model.boardTrouble({ code: 'duplicate-import-file', fileName: 'KANBAN-CONFIG.md' });
  assert.equal(repeated.title, 'KANBAN-CONFIG.md was selected twice');
  assert.match(repeated.copy, /KANBAN-CONFIG\.md was selected more than once\. Choose it only once/);
  assert.equal(model.boardTrouble('KANBAN-HISTORY.md appears more than once in the selected import.').file, 'KANBAN-HISTORY.md');
  assert.equal(model.boardTrouble({ code: 'duplicate-import-file' }).file, 'BOARD.md');
  const empty = model.boardTrouble({ code: 'empty-import' });
  assert.equal(empty.title, 'No board files were selected');
  assert.match(empty.copy, /Choose BOARD\.md, KANBAN-CONFIG\.md and KANBAN-HISTORY\.md/);
});

test('each column, ticket and formatting failure has its own plain explanation', () => {
  const board = boardWith('- [ ] AO-001 — A ticket · P2 · area:internal');
  const cases = [
    ['Expected at least one board column; found none.', /at least one, a heading such as ## Next/, true],
    ['The board has a maximum of 10 columns.', /up to 10 columns/],
    ['The columns do not match the settings.', /same columns in the same order/],
    ['Expected five board columns.', /Keep all five headings/, true],
    ['Custom board columns must include a marker.', /Every column heading.*its own column marker/, true],
    ['Duplicate board column ID.', /Two columns use the same ID/],
    ['Invalid column ID.', /lower-case letters, numbers and hyphens/],
    ['Column names must be distinct.', /different, not empty, and no longer than 40/],
    ['Duplicate card ID: AO-001.', /Two tickets use AO-001/],
    ['Duplicate card ID.', /Two tickets use the same number/],
    ['AO-001 must use [x] in Done.', /wrong box for its column/],
    ['This ticket must use [ ] outside Done.', /This ticket has the wrong box/],
    ['Missing label configuration: garden.', /label garden/],
    ['Missing label configuration.', /a label that is not/],
    ['Missing person configuration: mia.', /person mia/],
    ['Missing person configuration.', /a person who is not/],
    ['Detail indentation is wrong.', /needs four spaces/, true],
    ['Description-continuation on line 4.', /needs six spaces/, true],
    ['Detail must stay on one physical line.', /must stay on one line/, true],
    ['Invalid card format.', /Check its number, title, priority and label/, true],
    ['BOARD.md uses mixed line endings.', /Use Tidy the file to make them match/],
    ['Tickets must be separated by exactly one blank line.', /exactly one empty line/],
    ['BOARD.md differs from canonical formatting.', /Some spacing in BOARD\.md/],
    ['The bundle version must be positive.', /positive whole number/],
    ['Invalid history event.', /A row in the history cannot be read/],
  ];
  for (const [message, copy, help = false] of cases) {
    const trouble = model.boardTrouble(message, { boardSource: board });
    assert.match(trouble.copy, copy, message);
    assert.equal(trouble.help, help, message);
    assert.equal(trouble.technical, message);
    assert.doesNotMatch(trouble.copy, /canonical|configuration:|Invalid history|bundle version/i);
  }
  assert.equal(model.boardTrouble('Duplicate card ID: AO-001.', { boardSource: board }).line,
    board.split('\n').findIndex((line) => line.includes('AO-001')) + 1);
  const checked = model.boardTrouble('AO-001 must use [x] in Done.', { boardSource: board });
  assert.match(checked.text, /AO-001/);
  const noTicket = model.boardTrouble({ message: 'Missing person configuration: mia.', line: 4 },
    { boardSource: board });
  assert.match(noTicket.copy, /A ticket names the person mia/);
  assert.equal(model.boardTrouble({ message: 'Missing person configuration.', ticketId: 'AO-001' },
    { boardSource: boardWith('- [ ] AO-001 — A ticket · P2 · area:internal\n    - **Assignee:** mia') }).text,
  '    - **Assignee:** mia');
  assert.equal(model.boardTrouble({ message: 'Unknown', line: 99 }, { boardSource: board }).text, null);
  assert.match(model.boardTrouble('Duplicate assignee detail.').copy, /two people listed/);
  assert.match(model.boardTrouble('BOARD.md has an open Git conflict in line 7.').copy, /Keep the lines you want/);
  assert.equal(model.boardTrouble({ code: 'git-conflict' }).title, 'BOARD.md has an open Git conflict');
  assert.match(model.boardTrouble({ fileName: 'KANBAN-CONFIG.md', message: 'A board must have at least 1 column.' }).copy, /at least one column/);
  assert.match(model.boardTrouble({ ticketId: 'AO-999', message: 'Missing person configuration: mia.' }, { boardSource: board }).copy, /AO-999 names the person mia/);
  assert.match(model.boardTrouble({ ticketId: 'AO-001', message: 'Description-continuation on line 4.' }).copy, /belongs to AO-001/);
  assert.match(model.boardTrouble({ ticketId: 'AO-001', message: 'Detail must stay on one physical line.' }).copy, /belongs to AO-001/);
  assert.equal(model.boardTrouble().title, 'BOARD.md has a mistake');
  for (const [field, copy] of [['assignee', /two people listed/], ['diagram-picture', /two diagram picture settings/], ['', /two diagram picture settings/]]) {
    assert.match(model.boardTrouble({ code: 'duplicate-detail', field }).copy, copy);
  }
});

test('settings failures explain the field and retain lines supplied by a host', () => {
  const config = '# Config\n\n```json\n{\n  "x": 1\n  "y": 2\n}\n```';
  const cases = [
    ['KANBAN-CONFIG.md cannot contain both "entities" and legacy "customers".', /lists labels twice/],
    ['KANBAN-CONFIG.md configuration requires workspace.', /missing a setting the board needs/],
    ['KANBAN-CONFIG.md contains a duplicate label name.', /Two labels have the same name/],
    ['KANBAN-CONFIG.md: label ID garden is used by more than one entry.', /Two entries.*same ID/],
    ['KANBAN-CONFIG.md: label names cannot be blank.', /A name.*is missing/],
    ['KANBAN-CONFIG.md contains an invalid person entry.', /invalid ID or is not written correctly/],
    ['KANBAN-CONFIG.md contains an invalid color.', /A colour.*not valid/],
  ];
  for (const [message, copy] of cases) {
    const trouble = model.boardTrouble(message, { configSource: config });
    assert.equal(trouble.file, 'KANBAN-CONFIG.md');
    assert.match(trouble.copy, copy, message);
  }
  const comma = model.boardTrouble({ fileName: 'KANBAN-CONFIG.md', message: 'SyntaxError: Expected "," after property value (line 3 column 3)' },
    { configSource: config });
  assert.equal(comma.line, 5);
  assert.equal(comma.text, '  "x": 1');
  assert.match(comma.copy, /A comma is missing at the end of this line/);
  assert.equal(model.boardTrouble({ fileName: 'KANBAN-CONFIG.md', message: 'Expected property name (line 2 column 2)', line: 4 },
    { configSource: config }).line, 4);
  assert.equal(model.boardTrouble({ fileName: 'KANBAN-CONFIG.md', message: 'Expected property name (line 2 column 2)' }).line, 2);
  assert.equal(model.boardTrouble({ fileName: 'KANBAN-CONFIG.md', message: 'Expected property name (line 2 column 2)' },
    { configSource: 'invalid' }).line, 2);
  const physical = '# Config\n\n```json\n{\n  "x": 1\n  "y": 2\n}\n```';
  const line = model.boardTrouble({ fileName: 'KANBAN-CONFIG.md', message: 'Expected "," after property value (line 3 column 3)', line: 5 },
    { configSource: physical });
  assert.equal(line.line, 5);
  assert.equal(line.text, '  "x": 1');
  assert.equal(model.boardTrouble({ fileName: 'KANBAN-HISTORY.md', message: 'Invalid history event in line 3.', line: 3 }).title,
    'KANBAN-HISTORY.md has a mistake in line 3');
  assert.equal(model.boardTrouble({ message: 'A folder cannot be found', code: 'folder-not-found', folderName: 'garden' }).title, 'garden cannot be found');
  assert.equal(model.boardTrouble({ code: 'folder-not-found' }).title, 'This folder cannot be found');
  assert.equal(model.boardTrouble('This folder cannot be found').title, 'This folder cannot be found');
  const permission = model.boardTrouble({ code: 'permission', folderName: 'garden', denied: true });
  assert.equal(permission.title, 'Open garden again');
  assert.match(permission.copy, /Your browser did not allow it\. Nothing was changed/);
  assert.doesNotMatch(model.boardTrouble({ code: 'permission' }).copy, /Nothing was changed/);
  assert.equal(model.boardTrouble('NotAllowedError').title, 'Open this project again');
  assert.equal(model.boardTrouble({ message: 'canonical formatting', canNormalize: true }).canNormalize, true);
  const newer = model.boardTrouble({ code: 'unsupported-bundle-version', fileName: 'KANBAN-CONFIG.md', message: 'Bundle format 99 is not supported.' });
  assert.equal(newer.canRepair, false);
  assert.equal(newer.file, 'KANBAN-CONFIG.md');
  const pretty = `# Config\n\n\`\`\`json\n${JSON.stringify(model.parseConfig(CURRENT_CONFIG), null, 2)}\n\`\`\`\n`;
  const invalid = pretty.replace('"version": 1', '"version": invalid');
  assert.throws(() => model.parseConfig(invalid), (error) => {
    assert.equal(error.fileName, 'KANBAN-CONFIG.md');
    assert.equal(error.line, invalid.split('\n').findIndex((line) => line.includes('invalid')) + 1);
    return true;
  });
});

test('Firefox script filenames cannot replace bundle files or their physical JSON lines', () => {
  const config = '# Config\n\n```json\n{\n  "x": 1\n  "y": 2\n}\n```';
  const parse = JSON.parse;
  JSON.parse = () => {
    const error = new SyntaxError("JSON.parse: expected ',' or '}' after property value in object at line 3 column 3 of the JSON data");
    error.fileName = 'http://localhost:52800/';
    error.lineNumber = 377;
    throw error;
  };
  try {
    assert.throws(() => model.validateBundleSources(EMPTY_BOARD, config, HISTORY), (error) => {
      assert.equal(error.fileName, 'KANBAN-CONFIG.md');
      assert.equal(error.line, 5);
      assert.equal(error.code, 'missing-config-comma');
      const trouble = model.boardTrouble(error, { configSource: config });
      assert.equal(trouble.title, 'KANBAN-CONFIG.md has a mistake in line 5');
      assert.equal(trouble.text, '  "x": 1');
      return true;
    });
  } finally { JSON.parse = parse; }
  assert.equal(model.boardTrouble({ fileName: 'http://localhost:52800/', message: 'KANBAN-HISTORY.md has an open Git conflict in line 7.' }).file,
    'KANBAN-HISTORY.md');
});

test('WebKit script lines are ignored and a missing comma is found from the config itself', () => {
  const config = '# Config\n\n```json\n{\n  "x": 1\n  "y": 2\n}\n```';
  const parse = JSON.parse;
  JSON.parse = (source, ...args) => {
    try { return parse(source, ...args); }
    catch (error) {
      error.message = "JSON Parse error: Expected '}'";
      error.line = 9176;
      error.column = 20;
      throw error;
    }
  };
  try {
    assert.throws(() => model.validateBundleSources(EMPTY_BOARD, config, HISTORY), (error) => {
      assert.equal(error.fileName, 'KANBAN-CONFIG.md');
      assert.equal(error.line, 5);
      assert.equal(error.code, 'missing-config-comma');
      const trouble = model.boardTrouble(error, { configSource: config });
      assert.equal(trouble.title, 'KANBAN-CONFIG.md has a mistake in line 5');
      assert.equal(trouble.text, '  "x": 1');
      return true;
    });
    const multiple = config.replace('  "y": 2', '  "y": 2\n  "z": 3');
    assert.throws(() => model.parseConfig(multiple), (error) => {
      assert.equal(error.line, 5);
      assert.equal(error.code, 'missing-config-comma');
      return true;
    });
    const invalid = config.replace('"y": 2', '"y": invalid');
    assert.throws(() => model.parseConfig(invalid), (error) => {
      assert.equal(error.line, undefined);
      assert.equal(error.code, undefined);
      return true;
    });
  } finally { JSON.parse = parse; }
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
  const noPeople = CURRENT_CONFIG.replace(/,\n  "people": \[[\s\S]*?\]/, '');
  assert.doesNotMatch(noPeople, /"people"/);
  assert.throws(() => model.validateBundleSources(EMPTY_BOARD, noPeople, HISTORY), (error) => {
    const trouble = model.boardTrouble(error, { configSource: noPeople });
    assert.equal(trouble.file, 'KANBAN-CONFIG.md');
    assert.match(trouble.copy, /list of people/);
    return true;
  });
});

test('details need four spaces and the documented adjacent ticket example is valid', () => {
  const source = boardWith('- [ ] AO-001 — First · P2 · area:internal\n  - **Description:** First.\n\n- [ ] AO-002 — Second · P2 · area:internal');
  assert.throws(() => model.validateBundleSources(source, CONFIG, HISTORY), /four spaces/);
  assert.doesNotThrow(() => model.validateBundleSources(source.replace('  - **Description:**', '    - **Description:**'), CONFIG, HISTORY));
});

test('old settings explain each safe migration and manual settings failures retain their field', () => {
  const problems = [
    ['KANBAN-CONFIG.md does not declare a bundle version.', /older version and can be updated/],
    ['KANBAN-CONFIG.md uses the legacy "customers" key.', /older name for labels/],
    ['KANBAN-CONFIG.md omits canonical people or column defaults.', /missing the usual people or columns/],
    ['KANBAN-CONFIG.md requires a previewed migration.', /older version and must be updated/],
    ['KANBAN-CONFIG.md: invalid color for a person.', /six-digit colour/],
    ['KANBAN-CONFIG.md: invalid person entry.', /invalid ID/],
    ['KANBAN-CONFIG.md: invalid name for a label.', /A name.*is missing/],
    ['KANBAN-CONFIG.md: duplicate person ID.', /same ID/],
    ['KANBAN-CONFIG.md cannot contain both entities and customers.', /lists labels twice/],
    ['KANBAN-CONFIG.md: configuration requires people array.', /list of people/],
  ];
  for (const [message, expected] of problems) {
    const trouble = model.boardTrouble(message);
    assert.equal(trouble.file, 'KANBAN-CONFIG.md');
    assert.match(trouble.copy, expected);
    assert.equal(trouble.canRepair, true);
  }
  assert.equal(model.boardTrouble({ code: 'unsupported-bundle-version', fileName: 'KANBAN-CONFIG.md' }).canRepair, false);
  assert.equal(model.boardTrouble({ code: 'unsupported-bundle-version', fileName: 'KANBAN-CONFIG.md' }).copy,
    'This version of LedgerBoard cannot open that file. Open it with a newer version of LedgerBoard. Nothing was changed.');
  const source = boardWith('- [ ] AO-001 — First · P2 · area:internal\n\n- [ ] AO-001 — Second · P2 · area:internal');
  assert.throws(() => model.validateBundleSources(source, CONFIG, HISTORY), (error) => {
    const trouble = model.boardTrouble(error, { boardSource: source });
    assert.equal(trouble.ticket, 'AO-001');
    assert.equal(trouble.line, source.split('\n').findLastIndex(line => line.includes('AO-001')) + 1);
    assert.match(trouble.copy, /Give one a new ticket number/);
    return true;
  });
});
