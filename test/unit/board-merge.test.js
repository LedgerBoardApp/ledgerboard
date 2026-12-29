'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const model = require('../../src/webview/board-model.js');
const fixtures = require('../fixtures/board-fixtures.js');

const at = '2026-04-03T12:00:00.000Z';
const a = (title = 'Alpha', details = []) => fixtures.card({ id: 'AO-001', title, details });
const b = (title = 'Beta') => fixtures.card({ id: 'AO-002', title });
const c = (title = 'Gamma') => fixtures.card({ id: 'AO-003', title });
const d = (title = 'Delta') => fixtures.card({ id: 'AO-004', title });
const e = (title = 'Epsilon') => fixtures.card({ id: 'AO-005', title });

function board(columns = {}) {
  return fixtures.buildBoard(Object.fromEntries(
    Object.entries(columns).map(([column, cards]) => [column, cards.join('\n\n')]),
  ));
}

function bundle(boardSource = board({ Inbox: [a(), b(), c(), d()] }), configSource = fixtures.CURRENT_CONFIG, historySource = fixtures.HISTORY) {
  return { boardSource, configSource, historySource };
}

function marked(source) {
  return { ...source, boardSource: model.COLUMNS.reduce((value, column) =>
    value.replace(`## ${column.label}\n`, `## ${column.label} <!-- ledgerboard-column:${column.id} -->\n`), source.boardSource) };
}

function configChange(source, edit) {
  const parsed = model.parseConfig(source);
  edit(parsed);
  return model.serializeConfig(source, parsed);
}

function merge(base, local, external, resolutions) {
  return model.mergeBoardBundles({ base, local, external, resolutions });
}

function ids(source, column = 'inbox') {
  return model.parseBoard(source).columns.find((item) => item.id === column).cards.map((card) => card.id);
}

const event = (card, title, atValue = at) => `    ${JSON.stringify({
  at: atValue, card, event: 'updated', changes: ['title'], title,
})}\n`;

function editBundle(source, edit) {
  const board = model.parseBoard(source.boardSource);
  const config = model.parseConfig(source.configSource);
  edit(board, config);
  const aligned = model.reconfigureColumns(board, config.columns);
  const boardSource = model.serializeBoard(aligned);
  const configSource = model.serializeConfig(source.configSource, config);
  return { ...source, boardSource, configSource };
}

test('file reconciliation advances the raw base and keeps only the local field in an outside bundle', () => {
  const base = bundle();
  const local = editBundle(base, (doc) => { model.findCard(doc, 'AO-001').card.title = 'Mine'; });
  const external = editBundle(base, (doc, config) => {
    model.findCard(doc, 'AO-001').card.title = 'Their first';
    model.findCard(doc, 'AO-002').card.title = 'Their second';
    doc.columns[0].cards.reverse();
    const added = model.createCard(doc, { title: 'Their new ticket', area: 'internal', columnId: 'inbox' });
    doc.columns[0].cards = doc.columns[0].cards.filter((card) => card.id !== 'AO-004');
    doc.columns[0].cards.push(added);
    config.entities[0].name = 'Outside label';
  });
  external.historySource = model.appendHistory(external.historySource, [{ at, card: 'AO-004', event: 'deleted', title: 'Outside deletion' }]);
  const conflicts = model.mergeBoardBundles({ base, local, external }).conflicts;
  const first = model.reconcileFileBundle({ base, local, external, conflicts });
  assert.deepEqual(first.base, external);
  assert.deepEqual(first.conflicts.map((item) => item.id), ['ticket:AO-001:title']);
  assert.equal(model.findCard(model.parseBoard(first.bundle.boardSource), 'AO-001').card.title, 'Mine');
  assert.equal(model.findCard(model.parseBoard(first.bundle.boardSource), 'AO-002').card.title, 'Their second');
  assert.equal(model.findCard(model.parseBoard(first.bundle.boardSource), 'AO-004'), null);
  assert.equal(model.findCard(model.parseBoard(first.bundle.boardSource), 'AO-005').card.title, 'Their new ticket');
  assert.deepEqual(ids(first.bundle.boardSource), ['AO-003', 'AO-002', 'AO-001', 'AO-005']);
  assert.equal(model.parseConfig(first.bundle.configSource).entities[0].name, 'Outside label');
  assert.ok(first.bundle.historySource.includes('Outside deletion'));
  const edited = editBundle(first.bundle, (doc) => { model.findCard(doc, 'AO-003').card.title = 'My unrelated edit'; });
  const second = model.reconcileFileBundle({ base: first.base, local: edited, external: first.base, pending: first.questions });
  assert.deepEqual(second.base, external);
  assert.equal(model.findCard(model.parseBoard(second.bundle.boardSource), 'AO-002').card.title, 'Their second');
  assert.equal(model.findCard(model.parseBoard(second.bundle.boardSource), 'AO-003').card.title, 'My unrelated edit');
  assert.deepEqual(second.conflicts.map((item) => item.id), ['ticket:AO-001:title']);
});

test('file renames keep the assigned ticket once through review, watcher and save', () => {
  const base = bundle();
  const add = (source, title, id = 'AO-005') => editBundle(source, (doc) => {
    const card = model.createCard(doc, { title, area: 'internal', columnId: 'inbox' });
    card.id = id;
    doc.columns[0].cards.push(card);
  });
  const local = editBundle(add(base, 'Local proposal'), (doc) => model.moveCard(doc, 'AO-005', 'next'));
  const external = editBundle(add(base, 'External proposal'), (doc) => model.moveCard(doc, 'AO-005', 'done'));
  const review = model.reconcileFileBundle({ base, local, external, renames: { 'AO-005': 'AO-006' } });
  assert.deepEqual(review.renames, { 'AO-005': 'AO-006' });
  assert.deepEqual(review.base, external);
  assert.deepEqual(ids(review.bundle.boardSource), ['AO-001', 'AO-002', 'AO-003', 'AO-004']);
  assert.deepEqual(ids(review.bundle.boardSource, 'next'), ['AO-006']);
  assert.deepEqual(ids(review.bundle.boardSource, 'done'), ['AO-005']);
  assert.equal(model.findCard(model.parseBoard(review.bundle.boardSource), 'AO-005').card.title, 'External proposal');
  assert.equal(model.findCard(model.parseBoard(review.bundle.boardSource), 'AO-006').card.title, 'Local proposal');
  assert.equal(model.findCard(model.parseBoard(review.bundle.boardSource), 'AO-005').column.id, 'done');
  assert.equal(model.findCard(model.parseBoard(review.bundle.boardSource), 'AO-006').column.id, 'next');
  const watcher = model.reconcileFileBundle({ base: review.base, local: review.bundle, external: review.base });
  assert.deepEqual(watcher.base, external);
  assert.deepEqual(watcher.renames, undefined);
  const saved = editBundle(add(external, 'Local proposal', 'AO-006'), (doc) => model.moveCard(doc, 'AO-006', 'next'));
  const result = model.reconcileFileBundle({ base: watcher.base, local: watcher.bundle, external: saved,
    renames: { 'AO-005': 'AO-006' } });
  assert.deepEqual(result.base, saved);
  assert.deepEqual(ids(result.bundle.boardSource), ids(saved.boardSource));
  assert.equal(model.findCard(model.parseBoard(result.bundle.boardSource), 'AO-006').card.title, 'Local proposal');
  assert.equal(model.findCard(model.parseBoard(result.bundle.boardSource), 'AO-006').column.id, 'next');
  assert.equal(model.parseBoard(result.bundle.boardSource).columns.flatMap((column) => column.cards).filter((card) => card.title === 'Local proposal').length, 1);
});

test('assigned numbers keep a newer local ticket and remove an already copied original', () => {
  const base = marked(bundle());
  const add = (source, title, id = 'AO-005', column = 'inbox') => editBundle(source, (doc) => {
    const card = model.createCard(doc, { title, area: 'internal', columnId: column });
    card.id = id;
    doc.columns.find((item) => item.id === column).cards.push(card);
  });
  const local = add(add(base, 'My newer ticket'), 'My assigned ticket', 'AO-006');
  const external = add(add(base, 'Their original ticket'), 'My assigned ticket', 'AO-006');
  const renamed = model.reconcileFileBundle({ base, local, external, renames: { 'AO-005': 'AO-006' } });
  assert.deepEqual(ids(renamed.bundle.boardSource), ['AO-001', 'AO-002', 'AO-003', 'AO-004', 'AO-005', 'AO-006']);
  assert.equal(model.findCard(model.parseBoard(renamed.bundle.boardSource), 'AO-005').card.title, 'Their original ticket');
  assert.equal(model.findCard(model.parseBoard(renamed.bundle.boardSource), 'AO-006').card.title, 'My newer ticket');
  const copied = add(add(base, 'Same ticket'), 'Same ticket', 'AO-006');
  const assigned = add(base, 'Same ticket', 'AO-006');
  const deduplicated = model.reconcileFileBundle({ base, local: copied, external: assigned, renames: { 'AO-005': 'AO-006' } });
  assert.equal(model.findCard(model.parseBoard(deduplicated.bundle.boardSource), 'AO-005'), null);
  assert.equal(model.findCard(model.parseBoard(deduplicated.bundle.boardSource), 'AO-006').card.title, 'Same ticket');
  const unchanged = model.reconcileFileBundle({ base, local: base, external: base, renames: { 'AO-005': 'AO-005' } });
  assert.deepEqual(unchanged.renames, undefined);
  const moved = add(base, 'Their original ticket', 'AO-005', 'doing');
  const withoutColumn = editBundle(base, (doc, config) => { config.columns = config.columns.filter((item) => item.id !== 'doing'); });
  const missing = model.reconcileFileBundle({ base, local: add(withoutColumn, 'My ticket'), external: moved, renames: { 'AO-005': 'AO-006' } });
  assert.equal(model.findCard(model.parseBoard(missing.bundle.boardSource), 'AO-006').card.title, 'My ticket');
});

test('an invalid external bundle leaves the local board and its questions untouched', () => {
  const base = bundle();
  const local = editBundle(base, (doc) => { model.findCard(doc, 'AO-001').card.title = 'Mine'; });
  const pending = { 'ticket:AO-001:title': model.ticketConflict('AO-001', 'title', 'Alpha', 'Mine', 'Theirs') };
  const result = model.reconcileFileBundle({ base, local, external: { ...base, boardSource: 'broken' }, pending });
  assert.deepEqual(result.bundle, local);
  assert.deepEqual(result.questions, pending);
  assert.deepEqual(result.conflicts.map((item) => item.kind), ['bundle-invalid']);
});

test('arrived file values advance only our saved fields and keep newer local edits', () => {
  const base = bundle();
  const sent = editBundle(base, (doc, config) => {
    model.findCard(doc, 'AO-001').card.title = 'First save';
    doc.columns[0].cards.push({ ...model.createCard(doc, { title: 'New ticket', area: 'internal', columnId: 'inbox' }), id: 'AO-005' });
    config.entities[0].name = 'My label';
    config.columns[0].name = 'My column';
  });
  const external = editBundle(sent, (doc, config) => {
    model.findCard(doc, 'AO-002').card.title = 'Their unrelated edit';
    config.columns[0].name = 'Their column';
  });
  const board = model.arrivedBoard({ base: base.boardSource, sent: sent.boardSource, external: external.boardSource });
  const config = model.arrivedConfig(base.configSource, sent.configSource, external.configSource);
  assert.equal(model.findCard(model.parseBoard(board), 'AO-001').card.title, 'First save');
  assert.equal(model.findCard(model.parseBoard(board), 'AO-005').card.title, 'New ticket');
  assert.equal(model.findCard(model.parseBoard(board), 'AO-002').card.title, 'Beta');
  assert.equal(model.parseConfig(config).entities[0].name, 'My label');
  assert.equal(model.parseConfig(config).columns[0].name, 'Inbox');
  const later = editBundle(sent, (doc, config) => {
    model.findCard(doc, 'AO-001').card.title = 'Second save';
    model.findCard(doc, 'AO-005').card.detailValues.description = 'New details';
    config.entities[0].name = 'My newer label';
    config.columns[0].name = 'Their column';
  });
  const result = model.reconcileFileBundle({ base: { ...base, boardSource: board, configSource: config }, local: later, external });
  assert.deepEqual(result.conflicts, []);
  assert.equal(model.findCard(model.parseBoard(result.bundle.boardSource), 'AO-001').card.title, 'Second save');
  assert.equal(model.findCard(model.parseBoard(result.bundle.boardSource), 'AO-005').card.detailValues.description, 'New details');
  assert.equal(model.parseBoard(result.bundle.boardSource).columns[0].cards.filter((card) => card.title === 'New ticket').length, 1);
  assert.equal(model.parseConfig(result.bundle.configSource).entities[0].name, 'My newer label');
  assert.equal(model.parseConfig(result.bundle.configSource).columns[0].name, 'Their column');
});

test('arrived settings keep stable IDs, our saved order and deletions but not outside-only entries', () => {
  const base = bundle();
  const start = configChange(base.configSource, (config) => {
    config.entities.push({ id: 'extra', name: 'Extra', color: '#123456' });
    config.entities.push({ id: 'external', name: 'External', color: '#123456' });
  });
  const sent = configChange(start, (config) => {
    config.entities = config.entities.filter((entry) => entry.id !== 'external');
    config.entities.unshift({ id: 'mine', name: 'Mine', color: '#123456' });
    config.entities.reverse();
  });
  const ordered = model.parseConfig(model.arrivedConfig(start, sent, sent));
  assert.deepEqual(ordered.entities.map((entry) => entry.id), model.parseConfig(sent).entities.map((entry) => entry.id));
  assert.equal(ordered.entities.some((entry) => entry.id === 'external'), false);
  const external = configChange(sent, (config) => {
    config.entities.push({ id: 'theirs', name: 'Theirs', color: '#123456' });
    config.entities.push({ id: 'external', name: 'External', color: '#123456' });
  });
  const arrived = model.parseConfig(model.arrivedConfig(start, sent, external));
  assert.equal(arrived.entities.some((entry) => entry.id === 'external'), true);
  assert.equal(arrived.entities.some((entry) => entry.id === 'theirs'), false);
  assert.equal(arrived.entities.some((entry) => entry.id === 'mine'), true);
});

test('a save between two folder file edits does not complete or overwrite an inconsistent bundle', () => {
  const base = marked(bundle());
  const local = editBundle(base, (doc) => { model.findCard(doc, 'AO-001').card.title = 'Mine'; });
  const request = { base, nextBoardSource: local.boardSource, nextConfigSource: local.configSource, saveBoard: true, saveConfig: false };
  const renamedBoard = { ...base, boardSource: base.boardSource.replace('## Inbox', '## New name') };
  assert.notEqual(renamedBoard.boardSource, base.boardSource);
  const renamedConfig = configChange(base.configSource, (config) => { config.columns[0].name = 'New name'; });
  for (const current of [renamedBoard, { ...base, configSource: renamedConfig }]) {
    const plan = model.planBundleMergeSave({ request, current, at });
    assert.deepEqual(plan.changedFiles, []);
    assert.equal(plan.safeChanges, false);
    assert.equal(plan.conflicts[0].kind, 'bundle-invalid');
    assert.deepEqual(plan.bundle, current);
    const project = model.planBundleMergeSave({ request: { ...request, project: true }, current, at });
    assert.deepEqual(project.conflicts, []);
    assert.equal(project.safeChanges, true);
    assert.equal(model.findCard(model.parseBoard(project.bundle.boardSource), 'AO-001').card.title, 'Mine');
  }
});

test('settings questions apply stable order and safely ignore absent or invalid paths', () => {
  const config = model.parseConfig(fixtures.CURRENT_CONFIG);
  model.setConfigQuestion(config, 'columns.order', ['done', 'inbox', 'unknown']);
  assert.deepEqual(config.columns.slice(0, 2).map((item) => item.id), ['done', 'inbox']);
  model.setConfigQuestion(config, 'columns.missing.name', 'Ignored');
  model.setConfigQuestion(config, 'entities.internal', null);
  model.setConfigQuestion(config, 'entities.missing', null);
  model.setConfigQuestion(config, 'entities.new', { id: 'new', name: 'New', color: '#123456' });
  assert.equal(config.entities.some((item) => item.id === 'internal'), false);
  assert.equal(config.entities.some((item) => item.id === 'new'), true);
  assert.throws(() => model.setConfigQuestion(config, 'workspace.__proto__', 'invalid'), /settings field/);
});

test('an explicit host field question keeps the current local value when it was also the base', () => {
  const base = bundle();
  const local = editBundle(base, (doc, config) => { config.workspace.name = 'My current name'; });
  const external = base;
  const conflict = { id: 'config:workspace.name', scope: 'config', kind: 'field', field: 'workspace.name',
    base: 'Harness workspace', local: 'An old local value', external: 'Harness workspace' };
  const result = model.reconcileFileBundle({ base: local, local, external, conflicts: [conflict] });
  assert.equal(model.parseConfig(result.bundle.configSource).workspace.name, 'My current name');
  assert.equal(result.conflicts[0].local, 'My current name');
});

test('seeded file edits, outside changes, saves and answers keep one base and only real field questions', () => {
  const fields = [
    ['AO-001', 'title'], ['AO-001', 'description'], ['AO-001', 'priority'],
    ['AO-002', 'title'], ['AO-002', 'description'], ['AO-002', 'priority'],
    ['AO-003', 'title'], ['AO-003', 'description'], ['AO-003', 'priority'],
  ];
  const value = (source, [id, field]) => {
    const card = model.findCard(model.parseBoard(source.boardSource), id).card;
    return field === 'description' ? card.detailValues.description || '' : card[field];
  };
  const set = (source, field, next) => editBundle(source, (doc) => {
    const card = model.findCard(doc, field[0]).card;
    if (field[1] === 'description') card.detailValues.description = next;
    else card[field[1]] = next;
  });
  const key = (field) => field.join(':');
  for (let seed = 1; seed <= 320; seed++) {
    let random = seed;
    const pick = (limit) => { random = (Math.imul(random, 1664525) + 1013904223) >>> 0; return random % limit; };
    let base = bundle();
    let external = base;
    let local = base;
    let pending = {};
    const own = new Map();
    for (let step = 0; step < 14; step++) {
      const action = pick(5);
      if (action <= 1) {
        const field = fields[pick(fields.length)];
        const previous = value(local, field);
        const next = field[1] === 'priority' ? ['P1', 'P2', 'P3'][pick(3)] : `${seed}-${step}-${pick(13)}`;
        if (next === previous) continue;
        if (!own.has(key(field))) own.set(key(field), { field, baseline: previous, value: next });
        else own.get(key(field)).value = next;
        local = set(local, field, next);
      } else if (action === 2) {
        const field = fields[pick(fields.length)];
        const next = field[1] === 'priority' ? ['P1', 'P2', 'P3'][pick(3)] : `outside-${seed}-${step}-${pick(13)}`;
        external = set(external, field, next);
        if (step % 3 === 0) {
          external = editBundle(external, (doc, config) => {
            doc.columns[0].cards.reverse();
            config.entities[0].name = `Label ${seed}-${step}`;
            config.columns[1].name = `Doing ${seed}-${step}`;
            config.people.push({ id: `person-${seed}-${step}`, name: `Person ${step}`, color: '#123456' });
            config.workspace.boardTitle = `Board ${seed}-${step}`;
            if (step === 3) {
              const added = model.createCard(doc, { title: `Outside ${seed}`, area: 'internal', columnId: 'inbox' });
              added.id = 'AO-005';
              doc.columns[0].cards.push(added);
            }
            if (step === 6) doc.columns[0].cards = doc.columns[0].cards.filter((card) => card.id !== 'AO-004');
          });
          external.historySource = model.appendHistory(external.historySource, [{
            at: `2026-04-03T12:${String(step).padStart(2, '0')}:00.000Z`,
            card: 'AO-005', event: 'updated', changes: ['title'], title: `Outside ${seed}-${step}`,
          }]);
        }
      } else if (action === 3) {
        for (const [id, item] of own) {
          const theirs = value(external, item.field);
          if (theirs === item.baseline || theirs === item.value) {
            external = set(external, item.field, item.value);
            own.delete(id);
          }
        }
      } else if (Object.keys(pending).length) {
        const id = Object.keys(pending)[pick(Object.keys(pending).length)];
        const item = own.get(id.replace(/^ticket:/, '').replace(/:(title|description|priority)$/, ':$1'));
        if (item) {
          if (pick(2)) {
            external = set(external, item.field, item.value);
            local = set(local, item.field, item.value);
          } else local = set(local, item.field, value(external, item.field));
          own.delete(key(item.field));
          delete pending[id];
        }
      }
      const result = model.reconcileFileBundle({ base, local, external, pending });
      assert.deepEqual(result.base, external, `seed ${seed}, step ${step}: raw base`);
      assert.deepEqual(ids(result.bundle.boardSource), ids(external.boardSource), `seed ${seed}, step ${step}: order`);
      assert.equal(model.parseConfig(result.bundle.configSource).entities[0].name, model.parseConfig(external.configSource).entities[0].name);
      assert.equal(model.parseConfig(result.bundle.configSource).columns[1].name, model.parseConfig(external.configSource).columns[1].name);
      assert.deepEqual(model.parseConfig(result.bundle.configSource).people, model.parseConfig(external.configSource).people);
      assert.equal(model.parseConfig(result.bundle.configSource).workspace.boardTitle, model.parseConfig(external.configSource).workspace.boardTitle);
      assert.ok(result.bundle.historySource.includes(external.historySource.trimEnd()), `seed ${seed}, step ${step}: outside history`);
      const expected = new Set();
      for (const field of fields) {
        const item = own.get(key(field));
        const theirs = value(external, field);
        if (item && theirs !== item.baseline && theirs !== item.value) expected.add(`ticket:${key(field)}`);
        assert.equal(value(result.bundle, field), item ? item.value : theirs, `seed ${seed}, step ${step}: ${key(field)}`);
      }
      assert.deepEqual(new Set(Object.keys(result.questions)), expected, `seed ${seed}, step ${step}: questions`);
      assert.deepEqual(new Set(result.conflicts.map((conflict) => conflict.id)), expected, `seed ${seed}, step ${step}: conflicts`);
      base = result.base;
      local = result.bundle;
      pending = result.questions;
    }
  }
});

test('deleted configuration stays when the other side uses or changes it, without asking', () => {
  const base = bundle();
  const setup = configChange(base.configSource, (config) => {
    config.entities.push({ id: 'second', name: 'Second', color: '#123456' });
    config.people.push({ id: 'sam', name: 'Sam', color: '#123456' });
  });
  const start = { ...base, configSource: setup };
  const scenarios = [
    [(doc, config) => { config.columns = config.columns.filter((item) => item.id !== 'doing'); },
      (doc) => { model.moveCard(doc, 'AO-001', 'doing'); }, 'columns', 'doing'],
    [(doc, config) => { config.columns = config.columns.filter((item) => item.id !== 'doing'); },
      (doc, config) => { config.columns.find((item) => item.id === 'doing').name = 'Digging'; }, 'columns', 'doing'],
    [(doc, config) => { config.entities = config.entities.filter((item) => item.id !== 'second'); },
      (doc) => { model.findCard(doc, 'AO-001').card.area = 'second'; }, 'entities', 'second'],
    [(doc, config) => { config.people = config.people.filter((item) => item.id !== 'sam'); },
      (doc) => { model.findCard(doc, 'AO-001').card.detailValues.assignee = 'sam'; }, 'people', 'sam'],
  ];
  for (const [remove, change, list, id] of scenarios) {
    for (const turned of [false, true]) {
      const external = editBundle(start, turned ? change : remove);
      const local = editBundle(start, turned ? remove : change);
      const result = model.mergeBoardBundles({ base: start, local, external, project: true });
      assert.deepEqual(result.conflicts, []);
      model.validateBundleSources(result.bundle.boardSource, result.bundle.configSource, result.bundle.historySource);
      assert.ok(model.parseConfig(result.bundle.configSource)[list].some((entry) => entry.id === id));
      if (list === 'columns' && model.findCard(model.parseBoard(local.boardSource), 'AO-001').column.id === 'doing') {
        assert.deepEqual(ids(result.bundle.boardSource, 'doing'), ['AO-001']);
      }
    }
  }
  const local = editBundle(start, (doc, config) => { config.columns = config.columns.filter((item) => item.id !== 'doing'); });
  const external = editBundle(start, (doc, config) => { config.columns = config.columns.filter((item) => item.id !== 'doing'); });
  assert.deepEqual(model.mergeBoardBundles({ base: start, local, external, project: true }).conflicts, []);
  assert.equal(model.parseConfig(model.mergeBoardBundles({ base: start, local, external, project: true }).bundle.configSource)
    .columns.some((item) => item.id === 'doing'), false);
});

test('separate board and settings files are completed before comparing, without hiding broken files', () => {
  const base = bundle();
  const setup = configChange(base.configSource, (config) => {
    config.entities.push({ id: 'second', name: 'Second', color: '#123456' });
    config.people.push({ id: 'sam', name: 'Sam', color: '#654321' });
  });
  const start = { ...base, configSource: setup };
  const edits = [
    [(doc) => { model.findCard(doc, 'AO-001').card.detailValues.assignee = 'sam'; },
      (config) => { config.people = config.people.filter((item) => item.id !== 'sam'); }, 'people', 'sam', 'Sam'],
    [(doc) => { model.findCard(doc, 'AO-001').card.area = 'second'; },
      (config) => { config.entities = config.entities.filter((item) => item.id !== 'second'); }, 'entities', 'second', 'Second'],
    [(doc) => { model.moveCard(doc, 'AO-001', 'doing'); },
      (config) => { config.columns = config.columns.filter((item) => item.id !== 'doing'); }, 'columns', 'doing', 'Doing'],
  ];
  for (const [use, remove, list, id, name] of edits) {
    const local = editBundle(start, use);
    const remote = { ...local, configSource: configChange(start.configSource, remove) };
    assert.throws(() => model.validateBundleSources(remote.boardSource, remote.configSource, remote.historySource), /Missing|columns/);
    const merged = model.mergeBoardBundles({ base: start, local, external: remote, project: true });
    assert.deepEqual(merged.conflicts, []);
    model.validateBundleSources(merged.bundle.boardSource, merged.bundle.configSource, merged.bundle.historySource);
    assert.equal(model.parseConfig(merged.bundle.configSource)[list].find((item) => item.id === id).name, name);
    const completed = model.completeBundle(remote, start, local);
    assert.equal(model.parseConfig(completed.configSource)[list].find((item) => item.id === id).name, name);
    assert.equal(completed.boardSource, remote.boardSource);
    assert.equal(model.completeBundle(start, local), start);
  }
  const renamed = { ...start, configSource: configChange(start.configSource, (config) => { config.columns[2].name = 'Working'; }) };
  const completed = model.completeBundle(renamed, start);
  assert.equal(model.parseBoard(completed.boardSource).columns[2].label, 'Working');
  model.validateBundleSources(completed.boardSource, completed.configSource, completed.historySource);
  assert.deepEqual(model.mergeBoardBundles({ base: start, local: start, external: renamed, project: true }).conflicts, []);
  assert.throws(() => model.completeBundle({ ...start, configSource: 'broken' }, start), /KANBAN-CONFIG.md/);
  assert.throws(() => model.completeBundle({ ...start, boardSource: 'broken' }, start), /board/i);
  assert.throws(() => model.validateBundleSources(start.boardSource, start.configSource, `${start.historySource}\n    {broken}`), /history JSON/);
});

test('a later ticket deletion joins every open field into one deletion question', () => {
  const base = bundle();
  const local = bundle(board({ Inbox: [a('Mine', [['Description', 'Mine text']]), b(), c(), d()] }));
  const external = bundle(board({ Inbox: [a('Theirs', [['Description', 'Their text']]), b(), c(), d()] }));
  const first = model.mergeBoardBundles({ base, local, external, project: true });
  const pending = model.reconcileBoardQuestions({ bundle: local, external, conflicts: first.conflicts, incoming: true }).questions;
  assert.equal(Object.keys(pending).length, 2);
  const gone = bundle(board({ Inbox: [b(), c(), d()] }));
  for (const [here, there, deleted] of [[local, gone, 'there'], [gone, local, 'here']]) {
    const next = model.reconcileBoardQuestions({ bundle: here, external: there, pending, incoming: true });
    assert.deepEqual(Object.keys(next.questions), ['ticket:AO-001:ticket']);
    const question = next.questions['ticket:AO-001:ticket'];
    assert.equal(question.kind, 'delete-edit');
    assert.equal(question.deleted, deleted);
    assert.equal(question.local?.title ?? null, here === local ? 'Mine' : null);
    assert.equal(question.external?.title ?? null, there === local ? 'Mine' : null);
    assert.equal(model.questionValue(model.applyBoardQuestions(next.bundle, next.questions, 'external', there), question)?.title ?? null,
      there === local ? 'Mine' : null);
    const answer = model.chooseBoardQuestions(next.bundle, next.questions, 'other', there);
    assert.deepEqual(answer.questions, {});
    assert.equal(Boolean(model.findCard(model.parseBoard(answer.bundle.boardSource), 'AO-001')), there === local);
  }
});

test('only names conflict in settings and distinct new labels never become unreadable', () => {
  const base = bundle();
  const local = editBundle(base, (doc, config) => {
    config.workspace.boardTitle = 'My board';
    config.workspace.name = 'My name';
    config.workspace.timezone = 'Europe/London';
    config.appearance.accent = '#123456';
    config.appearance.density = 'compact';
    config.columns[1].name = 'Same name';
    config.entities[0].name = 'Shared';
    config.entities.push({ id: 'mine', name: 'Mine', color: '#123456' });
  });
  const external = editBundle(base, (doc, config) => {
    config.workspace.boardTitle = 'Their board';
    config.workspace.name = 'Their name';
    config.workspace.timezone = 'Europe/Paris';
    config.appearance.accent = '#654321';
    config.appearance.density = 'comfortable';
    config.columns[1].name = 'Their next';
    config.entities[0].name = 'Their label';
    config.entities.push({ id: 'theirs', name: 'Mine', color: '#654321' });
  });
  const merged = model.mergeBoardBundles({ base, local, external, project: true });
  assert.deepEqual(merged.conflicts.map((item) => item.field).sort(), [
    'columns.next.name', 'entities.internal.name', 'workspace.boardTitle', 'workspace.name',
  ]);
  const config = model.parseConfig(merged.bundle.configSource);
  assert.equal(config.workspace.timezone, 'Europe/London');
  assert.equal(config.appearance.accent, '#123456');
  assert.equal(config.appearance.density, 'compact');
  assert.equal(config.entities.find((item) => item.id === 'theirs').name, 'Mine');
  assert.equal(config.entities.find((item) => item.id === 'mine').name, 'Mine 2');
  model.validateBundleSources(merged.bundle.boardSource, merged.bundle.configSource, merged.bundle.historySource);
});

test('open field values retain their configuration when a later save removes it', () => {
  const base = bundle();
  const setup = configChange(base.configSource, (config) => {
    config.entities.push({ id: 'second', name: 'Second', color: '#123456' });
    config.people.push({ id: 'sam', name: 'Sam', color: '#123456' });
  });
  const start = { ...base, configSource: setup };
  const local = editBundle(start, (doc) => { model.findCard(doc, 'AO-001').card.area = 'second'; });
  const external = editBundle(start, (doc) => { model.findCard(doc, 'AO-001').card.area = 'internal'; });
  const initial = model.mergeBoardBundles({ base: start, local, external, project: true });
  const pending = model.reconcileBoardQuestions({ bundle: local, external, conflicts: initial.conflicts, incoming: true }).questions;
  const removed = editBundle(start, (doc, config) => {
    config.entities = config.entities.filter((item) => item.id !== 'second');
    config.people = config.people.filter((item) => item.id !== 'sam');
  });
  const projected = model.applyBoardQuestions(removed, {
    ...pending,
    'ticket:AO-001:assignee': { id: 'ticket:AO-001:assignee', scope: 'ticket', kind: 'field', ticketId: 'AO-001',
      field: 'assignee', local: '', external: 'sam' },
  }, 'external', start);
  model.validateBundleSources(projected.boardSource, projected.configSource, projected.historySource);
  assert.ok(model.parseConfig(projected.configSource).people.some((item) => item.id === 'sam'));
  assert.equal(model.findCard(model.parseBoard(projected.boardSource), 'AO-001').card.detailValues.assignee, 'sam');
});

test('an older received configuration without people does not erase the current directory', () => {
  const current = bundle();
  const received = bundle(undefined, fixtures.CONFIG);
  const question = { id: 'ticket:AO-001:title', scope: 'ticket', kind: 'field', field: 'title',
    ticketId: 'AO-001', local: 'Mine', external: 'Received' };
  const projected = model.applyBoardQuestions(current, { [question.id]: question }, 'external', received);
  assert.equal(projected.configSource, current.configSource);
  assert.deepEqual(model.parseConfig(projected.configSource).people.map((person) => person.id), ['alex-smith']);
  assert.equal(model.findCard(model.parseBoard(projected.boardSource), 'AO-001').card.title, 'Received');
});

test('settings questions refuse prototype paths without changing Object.prototype', () => {
  const base = bundle();
  for (const field of ['__proto__.polluted', 'constructor.prototype.polluted', 'prototype.polluted']) {
    const question = { id: `config:${field}`, scope: 'config', kind: 'field', field, local: null, external: true };
    try {
      assert.throws(() => model.applyBoardQuestions(base, { [question.id]: question }, 'external'), /settings field cannot be changed/i);
      assert.equal({}.polluted, undefined);
    } finally {
      delete Object.prototype.polluted;
    }
  }
});

test('fixed-seed concurrent configuration and ticket edits always produce readable working and sent boards', () => {
  const base = bundle();
  const setup = configChange(base.configSource, (config) => {
    config.entities.push({ id: 'second', name: 'Second', color: '#123456' });
    config.people.push({ id: 'sam', name: 'Sam', color: '#123456' });
    config.columns.push({ id: 'spare', name: 'Spare' });
  });
  const start = editBundle({ ...base, configSource: setup }, () => {});
  let seed = 731;
  const random = (limit) => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return (seed >>> 8) % limit; };
  const edits = [
    (doc, config, side) => { model.findCard(doc, 'AO-001').card.title = `${side} title`; },
    (doc, config, side) => { model.findCard(doc, 'AO-001').card.detailValues.description = `${side} text`; },
    (doc) => { model.findCard(doc, 'AO-001').card.area = 'second'; },
    (doc) => { model.findCard(doc, 'AO-001').card.detailValues.assignee = 'sam'; },
    (doc) => { model.moveCard(doc, 'AO-001', 'spare'); },
    (doc, config) => { config.entities = config.entities.filter((entry) => entry.id !== 'second'); },
    (doc, config) => { config.people = config.people.filter((entry) => entry.id !== 'sam'); },
    (doc, config) => { config.columns = config.columns.filter((entry) => entry.id !== 'spare'); },
    (doc, config, side) => { config.entities.find((entry) => entry.id === 'second').name = `${side} label`; },
    (doc, config, side) => { config.people.find((entry) => entry.id === 'sam').name = `${side} person`; },
    (doc, config, side) => { config.columns.find((entry) => entry.id === 'spare').name = `${side} column`; },
    (doc, config) => { config.entities.push({ id: 'new', name: 'New', color: '#654321' }); },
  ];
  for (let index = 0; index < 200; index++) {
    const left = random(edits.length);
    const right = random(edits.length);
    const local = editBundle(start, (doc, config) => edits[left](doc, config, 'Here'));
    const external = editBundle(start, (doc, config) => edits[right](doc, config, 'There'));
    const result = model.mergeBoardBundles({ base: start, local, external, project: true });
    model.validateBundleSources(result.bundle.boardSource, result.bundle.configSource, result.bundle.historySource);
    for (const [use, remove, list, id] of [[2, 5, 'entities', 'second'], [3, 6, 'people', 'sam'], [4, 7, 'columns', 'spare']]) {
      if ((left === use && right === remove) || (left === remove && right === use)) {
        assert.ok(model.parseConfig(result.bundle.configSource)[list].some((entry) => entry.id === id), `case ${index}: ${id}`);
        assert.deepEqual(result.conflicts, []);
      }
    }
    assert.ok(result.conflicts.every((item) => item.kind === 'field'));
    const open = model.reconcileBoardQuestions({ bundle: result.bundle, external, conflicts: result.conflicts, incoming: true });
    const projected = model.applyBoardQuestions(open.bundle, open.questions, 'external', external);
    model.validateBundleSources(projected.boardSource, projected.configSource, projected.historySource);
    const answer = model.chooseBoardQuestions(open.bundle, open.questions, index % 2 ? 'mine' : 'other', external);
    assert.deepEqual(answer.questions, {});
    model.validateBundleSources(answer.bundle.boardSource, answer.bundle.configSource, answer.bundle.historySource);
  }
});

test('project history unions divergent rows in external order and follows a renumbered local ticket', () => {
  const base = bundle(board({ Inbox: [a(), b()] }));
  const local = bundle(board({ Inbox: [a(), b(), c('Mine')] }), fixtures.CURRENT_CONFIG,
    fixtures.HISTORY + event('AO-003', 'Mine') + event('AO-002', 'Local beta'));
  const external = bundle(board({ Inbox: [a(), b(), c('Theirs')] }), fixtures.CURRENT_CONFIG,
    fixtures.HISTORY + event('AO-003', 'Theirs') + event('AO-001', 'External alpha'));
  const numbers = model.incomingNumbers({ base, local, external });
  const result = model.mergeBoardBundles({ base, local: { ...local, boardSource: model.renumberTickets(local.boardSource, numbers),
    historySource: model.renumberHistory(local.historySource, numbers, base.historySource) }, external, project: true });
  assert.deepEqual(result.conflicts, []);
  assert.deepEqual(numbers, { 'AO-003': 'AO-004' });
  assert.deepEqual(model.parseHistory(result.bundle.historySource).events.map((row) => [row.card, row.title]), [
    ['AO-003', 'Theirs'], ['AO-001', 'External alpha'], ['AO-004', 'Mine'], ['AO-002', 'Local beta'],
  ]);
  assert.equal(model.parseHistory(result.bundle.historySource).events.length, 4);
});

test('a stale page save follows an already renumbered ticket without confusing a reused ID', () => {
  const base = bundle(board({ Inbox: [a(), b(), c('B one'), d('B two')] }));
  const local = bundle(board({ Inbox: [a(), b(), c('B one'), d('B two'), e('B three')] }));
  const external = bundle(board({ Inbox: [a(), b(), c('A one'), d('A two'), e('B one'),
    fixtures.card({ id: 'AO-006', title: 'B two' })] }));
  const steps = [{ 'AO-003': 'AO-005', 'AO-004': 'AO-006' }];
  const moved = model.savedNumbers({ base, next: local.boardSource, current: external, steps });
  const result = model.mergeBoardBundles({ base: { ...base, boardSource: model.renumberTickets(base.boardSource, moved.base) },
    local: { ...local, boardSource: model.renumberTickets(local.boardSource, moved.numbers) }, external, project: true });
  assert.deepEqual(result.conflicts, []);
  assert.deepEqual(model.parseBoard(result.bundle.boardSource).columns[0].cards.map((card) => [card.id, card.title]), [
    ['AO-001', 'Alpha'], ['AO-002', 'Beta'], ['AO-003', 'A one'], ['AO-004', 'A two'],
    ['AO-005', 'B one'], ['AO-006', 'B two'], ['AO-007', 'B three'],
  ]);
  assert.deepEqual(moved.numbers, { 'AO-003': 'AO-005', 'AO-004': 'AO-006', 'AO-005': 'AO-007' });
});

test('saved ticket numbers use recorded steps and reserve reused numbers without matching titles', () => {
  const base = bundle(board({ Inbox: [a(), b(), c('Test'), d('Call')] }));
  const next = board({ Inbox: [a(), b(), c('Test'), d('Call'), e('Test')] });
  const current = bundle(board({ Inbox: [a(), b(), c('Other'), d('Else'), e('Test'),
    fixtures.card({ id: 'AO-006', title: 'Call' })] }));
  const steps = [{ 'AO-003': 'AO-005', 'AO-004': 'AO-006' }];
  const result = model.savedNumbers({ base, next, current, steps });
  assert.deepEqual(result, { base: { 'AO-003': 'AO-005', 'AO-004': 'AO-006' },
    numbers: { 'AO-003': 'AO-005', 'AO-004': 'AO-006', 'AO-005': 'AO-007' } });
  assert.deepEqual(ids(model.renumberTickets(next, result.numbers)), ['AO-001', 'AO-002', 'AO-005', 'AO-006', 'AO-007']);
});

test('an identified save maps its new ticket and reserves that target before a different ticket reuses it', () => {
  const base = bundle(board());
  const next = board({ Inbox: [a('Changed meanwhile'), b('Distinct later ticket')] });
  const current = bundle(board({ Inbox: [a('Other tab'), b('Saved first ticket')] }));
  const known = { 'AO-001': 'AO-002' };
  const result = model.savedNumbers({ base, next, current, known });
  assert.deepEqual(result, { base: {}, numbers: { 'AO-001': 'AO-002', 'AO-002': 'AO-003' } });
  assert.deepEqual(ids(model.renumberTickets(next, result.numbers)), ['AO-002', 'AO-003']);
  assert.deepEqual(model.savedNumbers({ base, next: board({ Inbox: [a('Changed meanwhile')] }), current, known }),
    { base: {}, numbers: { 'AO-001': 'AO-002' } });
});

test('identical new tickets keep their numbers and history notes survive renumbering', () => {
  const base = bundle(board({ Inbox: [a()] }));
  const same = bundle(board({ Inbox: [a(), b()] }));
  assert.deepEqual(model.incomingNumbers({ base, local: same, external: same }), {});
  const local = { ...same, historySource: fixtures.HISTORY + '## Local note\n' + event('AO-002', 'New ticket') };
  const external = bundle(board({ Inbox: [a(), b('Different')] }));
  assert.deepEqual(model.incomingNumbers({ base, local, external }), { 'AO-002': 'AO-003' });
  assert.equal(model.renumberHistory(local.historySource, { 'AO-002': 'AO-003' }, base.historySource),
    fixtures.HISTORY + '## Local note\n' + event('AO-003', 'New ticket'));
  assert.deepEqual(model.incomingNumbers({ base: { ...base, boardSource: '' }, local, external }), { 'AO-002': 'AO-003' });
});

test('merges disjoint tickets and preserves an external addition and its exact history', () => {
  const base = bundle();
  const local = bundle(board({ Inbox: [b(), c(), d()], Doing: [a()] }));
  const external = bundle(board({ Inbox: [a(), b(), c(), d(), e()] }), fixtures.CURRENT_CONFIG,
    fixtures.HISTORY + event('AO-005', 'Epsilon'));
  const result = merge(base, local, external);

  assert.deepEqual(result.conflicts, []);
  assert.deepEqual(ids(result.bundle.boardSource), ['AO-002', 'AO-003', 'AO-004', 'AO-005']);
  assert.deepEqual(ids(result.bundle.boardSource, 'doing'), ['AO-001']);
  assert.equal(result.bundle.historySource, external.historySource);
  assert.ok(result.changes.some((item) => item.ticketId === 'AO-005' && item.kind === 'ticket-added'));
  model.validateBundleSources(result.bundle.boardSource, result.bundle.configSource, result.bundle.historySource);
});

test('merges different fields on the same ticket without overwriting either edit', () => {
  const base = bundle();
  const local = bundle(board({ Inbox: [a('Alpha', [['Assignee', 'alex-smith']]), b(), c(), d()] }));
  const external = bundle(board({ Inbox: [a('External title'), b(), c(), d()] }));
  const result = merge(base, local, external);

  assert.deepEqual(result.conflicts, []);
  assert.equal(model.findCard(model.parseBoard(result.bundle.boardSource), 'AO-001').card.title, 'External title');
  assert.equal(model.findCard(model.parseBoard(result.bundle.boardSource), 'AO-001').card.detailValues.assignee, 'alex-smith');
  assert.ok(result.changes.some((item) => item.ticketId === 'AO-001' && item.field === 'title'));
});

test('reports field conflicts without choosing last writer and applies a field-specific decision', () => {
  const base = bundle();
  const local = bundle(board({ Inbox: [a('Local title'), b('Local beta'), c(), d()] }));
  const external = bundle(board({ Inbox: [a('External title'), b(), c(), d()] }));
  const result = merge(base, local, external);

  assert.equal(result.conflicts.length, 1);
  const conflict = result.conflicts[0];
  assert.equal(conflict.id, 'ticket:AO-001:title');
  assert.equal(conflict.base, 'Alpha');
  assert.equal(conflict.local, 'Local title');
  assert.equal(conflict.external, 'External title');
  assert.equal(model.findCard(model.parseBoard(result.bundle.boardSource), 'AO-001').card.title, 'External title');
  assert.equal(model.findCard(model.parseBoard(result.bundle.boardSource), 'AO-002').card.title, 'Local beta');
  const chosen = merge(base, local, external, { [conflict.id]: 'mine' });
  assert.deepEqual(chosen.conflicts, []);
  assert.equal(model.findCard(model.parseBoard(chosen.bundle.boardSource), 'AO-001').card.title, 'Local title');
  assert.equal(model.findCard(model.parseBoard(chosen.bundle.boardSource), 'AO-002').card.title, 'Local beta');
  for (const choice of ['external', 'on-disk']) {
    const remote = merge(base, local, external, { [conflict.id]: choice });
    assert.deepEqual(remote.conflicts, []);
    assert.equal(model.findCard(model.parseBoard(remote.bundle.boardSource), 'AO-001').card.title, 'External title');
  }
});

test('stale ticket questions disappear when neither copy contains the ticket and unrelated conflicts are ignored', () => {
  const base = bundle();
  const here = bundle(board({ Inbox: [b()] }));
  const there = bundle(board({ Inbox: [b('Another change')] }));
  const question = { id: 'ticket:AO-001:title', scope: 'ticket', kind: 'field', field: 'title', ticketId: 'AO-001',
    base: 'Alpha', local: 'Mine', external: 'Theirs' };
  const result = model.reconcileBoardQuestions({ bundle: here, external: there, pending: { [question.id]: question },
    conflicts: [{ id: 'bundle:invalid', scope: 'bundle', kind: 'bundle-invalid', field: 'bundle' }], incoming: true });
  assert.deepEqual(result.questions, {});
  assert.equal(result.bundle.boardSource, here.boardSource);
  assert.equal(result.bundle.configSource, base.configSource);
  assert.deepEqual(ids(result.bundle.boardSource), ['AO-002']);
});

test('an unsafe host field remains visible without being projected into the board', () => {
  const base = bundle();
  const conflict = { id: 'config:__proto__.polluted', scope: 'config', kind: 'field', field: '__proto__.polluted', local: null, external: true };
  const result = model.reconcileFileBundle({ base, local: base, external: base, conflicts: [conflict] });
  assert.deepEqual(result.bundle, base);
  assert.deepEqual(result.conflicts, [conflict]);
  assert.deepEqual(model.reconcileFileBundle({ base, local: base, external: base, pending: { [conflict.id]: conflict } }).conflicts, [conflict]);
  assert.throws(() => model.applyBoardQuestions(base, { [conflict.id]: conflict }, 'external'), /This settings field cannot be changed/);
});

test('an unknown setting removed here stays removed when another copy changes it', () => {
  const base = bundle(undefined, fixtures.FUTURE_FIELDS_CONFIG);
  const local = bundle(undefined, configChange(base.configSource, (config) => { delete config.workspace.futureWorkspaceField; }));
  const external = bundle(undefined, configChange(base.configSource, (config) => { config.workspace.futureWorkspaceField = 'changed'; }));
  const result = merge(base, local, external);
  assert.deepEqual(result.conflicts, []);
  assert.equal(model.parseConfig(result.bundle.configSource).workspace.futureWorkspaceField, undefined);
});

test('field questions preserve mine, project theirs for upload and apply each answer independently', () => {
  const base = bundle();
  const local = bundle(board({ Inbox: [a('Mine', [['Description', 'My text']]), b('Local beta'), c(), d()] }));
  const external = bundle(board({ Inbox: [a('Theirs', [['Description', 'Their text']]), b(), c(), d()] }));
  const merged = model.mergeBoardBundles({ base, local, external, project: true });
  const pending = model.reconcileBoardQuestions({ bundle: merged.bundle, external, conflicts: merged.conflicts, incoming: true });
  assert.deepEqual(Object.keys(pending.questions), ['ticket:AO-001:title', 'ticket:AO-001:description']);
  assert.equal(model.findCard(model.parseBoard(pending.bundle.boardSource), 'AO-001').card.title, 'Mine');
  assert.equal(model.findCard(model.parseBoard(pending.bundle.boardSource), 'AO-002').card.title, 'Local beta');
  const projected = model.applyBoardQuestions(pending.bundle, pending.questions, 'external');
  assert.equal(model.findCard(model.parseBoard(projected.boardSource), 'AO-001').card.title, 'Theirs');
  assert.equal(model.findCard(model.parseBoard(projected.boardSource), 'AO-001').card.detailValues.description, 'Their text');
  assert.equal(model.findCard(model.parseBoard(projected.boardSource), 'AO-002').card.title, 'Local beta');
  const combined = model.chooseBoardQuestions(pending.bundle, pending.questions, { 'ticket:AO-001:description': 'both' });
  assert.equal(model.findCard(model.parseBoard(combined.bundle.boardSource), 'AO-001').card.detailValues.description, 'My text\n\nTheir text');
  assert.deepEqual(Object.keys(combined.questions), ['ticket:AO-001:title']);
  const all = model.chooseBoardQuestions(pending.bundle, pending.questions, 'external');
  assert.equal(model.findCard(model.parseBoard(all.bundle.boardSource), 'AO-001').card.title, 'Theirs');
  assert.deepEqual(all.questions, {});
});

test('waiting field questions renew only the changed side, clear equality and follow renumbering', () => {
  const base = bundle();
  const local = bundle(board({ Inbox: [a('Mine'), b(), c(), d()] }));
  const external = bundle(board({ Inbox: [a('Theirs'), b(), c(), d()] }));
  const merged = model.mergeBoardBundles({ base, local, external, project: true });
  const first = model.reconcileBoardQuestions({ bundle: merged.bundle, external, conflicts: merged.conflicts, incoming: true });
  const newer = { ...local, boardSource: local.boardSource.replace('Mine', 'Mine again') };
  const saved = model.reconcileBoardQuestions({ bundle: newer, pending: first.questions });
  assert.equal(saved.questions['ticket:AO-001:title'].local, 'Mine again');
  assert.equal(saved.questions['ticket:AO-001:title'].external, 'Theirs');
  const remote = { ...external, boardSource: external.boardSource.replace('Theirs', 'Theirs again') };
  const received = model.reconcileBoardQuestions({ bundle: newer, external: remote, pending: saved.questions, incoming: true });
  assert.equal(received.questions['ticket:AO-001:title'].local, 'Mine again');
  assert.equal(received.questions['ticket:AO-001:title'].external, 'Theirs again');
  const same = model.reconcileBoardQuestions({ bundle: newer, external: newer, pending: received.questions, incoming: true });
  assert.deepEqual(same.questions, {});
  const moved = model.renumberBoardQuestions(received.questions, { 'AO-001': 'AO-009' });
  assert.deepEqual(Object.keys(moved), ['ticket:AO-009:title']);
  assert.equal(moved['ticket:AO-009:title'].ticketId, 'AO-009');
});

test('a ticket deletion in either direction stays a value, and columns and labels use stable IDs', () => {
  const base = bundle();
  const deleted = bundle(board({ Inbox: [b(), c(), d()] }));
  const edited = bundle(board({ Inbox: [a('Edited'), b(), c(), d()] }));
  for (const [local, external] of [[deleted, edited], [edited, deleted]]) {
    const merged = model.mergeBoardBundles({ base, local, external, project: true });
    const pending = model.reconcileBoardQuestions({ bundle: merged.bundle, external, conflicts: merged.conflicts, incoming: true });
    const question = pending.questions['ticket:AO-001:ticket'];
    assert.equal(question.deleted, local === deleted ? 'here' : 'there');
    assert.equal(Boolean(model.findCard(model.parseBoard(pending.bundle.boardSource), 'AO-001')), local === edited);
    assert.equal(Boolean(model.findCard(model.parseBoard(model.applyBoardQuestions(pending.bundle, pending.questions, 'external').boardSource), 'AO-001')), external === edited);
  }
  const localConfig = configChange(base.configSource, (config) => { config.entities[0].name = 'Mine'; config.columns[0].name = 'Mine column'; });
  const remoteConfig = configChange(base.configSource, (config) => { config.entities[0].name = 'Theirs'; config.columns[0].name = 'Their column'; });
  const local = bundle(model.serializeBoard(model.reconfigureColumns(model.parseBoard(base.boardSource), model.parseConfig(localConfig).columns)), localConfig);
  const external = bundle(model.serializeBoard(model.reconfigureColumns(model.parseBoard(base.boardSource), model.parseConfig(remoteConfig).columns)), remoteConfig);
  const result = model.mergeBoardBundles({ base, local, external, project: true });
  const pending = model.reconcileBoardQuestions({ bundle: result.bundle, external, conflicts: result.conflicts, incoming: true });
  assert.deepEqual(Object.keys(pending.questions).sort(), ['config:columns.inbox.name', 'config:entities.internal.name']);
  const projected = model.applyBoardQuestions(pending.bundle, pending.questions, 'external');
  assert.equal(model.parseConfig(projected.configSource).entities[0].name, 'Theirs');
  assert.equal(model.parseBoard(projected.boardSource).columns[0].label, 'Their column');
});

test('a waiting deletion restores its ticket between stable neighbors and renumbers every saved value', () => {
  const base = bundle();
  const local = bundle(board({ Inbox: [a(), b('My beta'), c(), d()] }));
  const external = bundle(board({ Inbox: [a(), c(), d()] }));
  const result = merge(base, local, external);
  const pending = model.reconcileBoardQuestions({ bundle: local, external, conflicts: result.conflicts, incoming: true });
  const question = pending.questions['ticket:AO-002:ticket'];
  assert.deepEqual(question.position, ['AO-001', 'AO-002', 'AO-003', 'AO-004']);
  const restored = model.applyBoardQuestions(external, pending.questions, 'local');
  assert.deepEqual(ids(restored.boardSource), ['AO-001', 'AO-002', 'AO-003', 'AO-004']);
  assert.equal(model.findCard(model.parseBoard(restored.boardSource), 'AO-002').card.title, 'My beta');
  const moved = model.renumberBoardQuestions(pending.questions, { 'AO-001': 'AO-008', 'AO-002': 'AO-009' });
  assert.deepEqual(Object.keys(moved), ['ticket:AO-009:ticket']);
  assert.deepEqual(moved['ticket:AO-009:ticket'].position, ['AO-008', 'AO-009', 'AO-003', 'AO-004']);
  assert.equal(moved['ticket:AO-009:ticket'].base.id, 'AO-009');
  assert.equal(moved['ticket:AO-009:ticket'].local.id, 'AO-009');
  assert.equal(moved['ticket:AO-009:ticket'].external, null);
  assert.equal(model.questionValue(restored, { ...question, ticketId: 'missing', field: 'title' }), null);
  const missingColumn = { ...question, local: { ...question.local, columnId: 'missing' } };
  assert.equal(model.applyBoardQuestions(external, { [question.id]: missingColumn }, 'local').boardSource, external.boardSource);
  const last = bundle(board({ Inbox: [a()] }));
  const afterPrevious = model.applyBoardQuestions(last, pending.questions, 'local');
  assert.deepEqual(ids(afterPrevious.boardSource), ['AO-001', 'AO-002']);
  const noNeighbors = model.applyBoardQuestions(bundle(board({})), {
    [question.id]: { ...question, position: [] },
  }, 'local');
  assert.deepEqual(ids(noNeighbors.boardSource), ['AO-002']);
  const unknownPosition = model.applyBoardQuestions(bundle(board({})), {
    [question.id]: { ...question, position: undefined },
  }, 'local');
  assert.deepEqual(ids(unknownPosition.boardSource), ['AO-002']);
});

test('a ticket choice never moves into a missing column or drops an existing ticket', () => {
  const base = bundle();
  const card = model.findCard(model.parseBoard(base.boardSource), 'AO-001').card;
  const question = { id: 'ticket:AO-001:ticket', scope: 'ticket', kind: 'delete-edit', field: 'ticket',
    ticketId: 'AO-001', local: { ...card, columnId: 'missing' }, external: null, position: [] };
  const result = model.applyBoardQuestions(base, { [question.id]: question }, 'local');
  assert.equal(model.findCard(model.parseBoard(result.boardSource), 'AO-001').card.columnId, 'inbox');
  assert.equal(model.findCard(model.parseBoard(result.boardSource), 'AO-001').card.title, 'Alpha');
});

test('merging distinct new columns respects the limit and moves tickets only when needed', () => {
  function addColumns(base, entries) {
    return editBundle(base, (_board, config) => {
      config.columns.push(...entries.map((id) => ({ id, name: id })));
    });
  }
  const base = addColumns(bundle(), ['one', 'two', 'three', 'four']);
  const local = addColumns(base, ['local']);
  const external = addColumns(base, ['external']);
  const normal = model.mergeBoardBundles({ base, local, external, project: true });
  assert.deepEqual(model.parseConfig(normal.bundle.configSource).columns.map((column) => column.id),
    ['inbox', 'next', 'doing', 'blocked', 'done', 'one', 'two', 'three', 'four', 'external']);
  model.validateBundleSources(normal.bundle.boardSource, normal.bundle.configSource, normal.bundle.historySource);

  const used = editBundle(local, (document) => { model.moveCard(document, 'AO-001', 'local'); });
  const keep = model.mergeBoardBundles({ base, local: used, external, project: true });
  assert.deepEqual(model.parseConfig(keep.bundle.configSource).columns.map((column) => column.id),
    ['inbox', 'next', 'doing', 'blocked', 'done', 'one', 'two', 'three', 'four', 'local']);
  assert.equal(model.findCard(model.parseBoard(keep.bundle.boardSource), 'AO-001').column.id, 'local');

  const theirUsed = editBundle(external, (document) => { model.moveCard(document, 'AO-002', 'external'); });
  const moved = model.mergeBoardBundles({ base, local: used, external: theirUsed, project: true });
  assert.deepEqual(model.parseConfig(moved.bundle.configSource).columns.map((column) => column.id),
    ['inbox', 'next', 'doing', 'blocked', 'done', 'one', 'two', 'three', 'four', 'external']);
  assert.equal(model.findCard(model.parseBoard(moved.bundle.boardSource), 'AO-001').column.id, 'external');
  assert.equal(model.findCard(model.parseBoard(moved.bundle.boardSource), 'AO-002').column.id, 'external');
  assert.deepEqual(ids(moved.bundle.boardSource, 'external').sort(), ['AO-001', 'AO-002']);
  model.validateBundleSources(moved.bundle.boardSource, moved.bundle.configSource, moved.bundle.historySource);
});

test('columns referenced by tickets are restored before a merge and a collision reserves history numbers', () => {
  const base = bundle();
  const local = bundle(board({ Inbox: [a(), b(), c(), d()], Doing: [e('Mine')] }));
  const external = bundle(board({ Inbox: [a(), b(), c(), d()], Doing: [e('Theirs')] }));
  const start = { ...base, historySource: fixtures.HISTORY + event('AO-009', 'Reserved in base') };
  const localHistory = { ...local, historySource: local.historySource + event('AO-010', 'Local history') };
  const externalHistory = { ...external, historySource: external.historySource + event('AO-011', 'External history') };
  const merged = model.mergeBoardBundles({ base: start, local: localHistory, external: externalHistory, project: true });
  assert.deepEqual(merged.conflicts, []);
  assert.deepEqual(merged.renames, { 'AO-005': 'AO-012' });
  assert.deepEqual(ids(merged.bundle.boardSource, 'doing'), ['AO-005', 'AO-012']);
  const restored = model.completeBundle({ ...local, configSource: configChange(local.configSource, config => {
    config.columns = config.columns.filter(column => column.id !== 'doing');
  }) }, start);
  assert.ok(model.parseConfig(restored.configSource).columns.some(column => column.id === 'doing'));
  assert.deepEqual(ids(restored.boardSource, 'doing'), ['AO-005']);
});

test('legacy settings supply missing labels without overwriting a distinct local setting', () => {
  const base = bundle();
  const boardSource = board({ Inbox: [fixtures.card({ id: 'AO-001', title: 'Alpha', area: 'garden' })] });
  const raw = JSON.parse(fixtures.LEGACY_CONFIG.match(/```json\s*([\s\S]*?)```/)[1]);
  const legacy = fixtures.LEGACY_CONFIG.replace(JSON.stringify(raw, null, 2), JSON.stringify({
    ...raw, customers: [...raw.customers, { id: 'garden', name: 'Garden', color: '#123456' }],
  }, null, 2));
  const bundleWithLegacy = { boardSource, configSource: legacy, historySource: fixtures.HISTORY };
  const filled = model.completeBundle(bundleWithLegacy, base);
  assert.equal(model.parseConfig(filled.configSource).entities.find(entry => entry.id === 'garden').name, 'Garden');
  const missing = model.completeBundle({ ...bundleWithLegacy, configSource: fixtures.CURRENT_CONFIG }, bundleWithLegacy);
  assert.equal(model.parseConfig(missing.configSource).entities.find(entry => entry.id === 'garden').name, 'Garden');
  assert.doesNotThrow(() => model.validateBundleSources(missing.boardSource, missing.configSource, missing.historySource));
});

test('an outside deletion removes an unknown setting without losing a local name change', () => {
  const base = bundle();
  const setup = configChange(base.configSource, config => { config.workspace.future = 'old'; });
  const start = { ...base, configSource: setup };
  const local = { ...start, configSource: configChange(setup, config => { config.workspace.name = 'Local name'; }) };
  const external = { ...start, configSource: configChange(setup, config => {
    delete config.workspace.future;
    config.workspace.boardTitle = 'Outside title';
  }) };
  const result = model.mergeBoardBundles({ base: start, local, external, project: true });
  assert.deepEqual(result.conflicts, []);
  const workspace = model.parseConfig(result.bundle.configSource).workspace;
  assert.equal(workspace.name, 'Local name');
  assert.equal(workspace.boardTitle, 'Outside title');
  assert.equal(Object.hasOwn(workspace, 'future'), false);
});

test('different last-column removals retain the external column instead of producing an empty board', () => {
  const base = editBundle(bundle(board()), (_board, config) => { config.columns = config.columns.slice(0, 2); });
  const local = editBundle(base, (_board, config) => { config.columns = config.columns.filter(column => column.id === 'inbox'); });
  const external = editBundle(base, (_board, config) => { config.columns = config.columns.filter(column => column.id === 'next'); });
  const merged = model.mergeBoardBundles({ base, local, external, project: true });
  assert.deepEqual(merged.conflicts, []);
  assert.deepEqual(model.parseConfig(merged.bundle.configSource).columns.map(column => column.id), ['next']);
  assert.deepEqual(model.parseBoard(merged.bundle.boardSource).columns.map(column => column.id), ['next']);
});

test('waiting configuration values add, replace and delete entries and order only known IDs', () => {
  const base = bundle();
  const config = configChange(base.configSource, (value) => {
    value.entities.push({ id: 'second', name: 'Second', color: '#123456' }, { id: 'third', name: 'Third', color: '#654321' });
    value.workspace.future = 'old';
  });
  const initial = { ...base, configSource: config };
  const question = (field, value) => ({
    id: `config:${field}`, scope: 'config', kind: 'field', field, local: value, external: null,
  });
  const newPerson = { id: 'new-person', name: 'New person', color: '#123456' };
  const changed = model.applyBoardQuestions(initial, {
    person: question('people.new-person', newPerson),
  }, 'local');
  assert.equal(model.parseConfig(changed.configSource).people.at(-1).name, 'New person');
  const updated = model.applyBoardQuestions(changed, {
    person: question('people.new-person', { ...newPerson, name: 'Updated person' }),
  }, 'local');
  assert.equal(model.parseConfig(updated.configSource).people.at(-1).name, 'Updated person');
  const removed = model.applyBoardQuestions(updated, {
    person: question('people.new-person', null),
    absent: question('people.absent', null),
    missing: question('entities.missing.name', 'Ignored'),
  }, 'local');
  assert.equal(model.parseConfig(removed.configSource).people.length, 1);
  const order = question('entities.order', ['third', 'internal']);
  const ordered = model.applyBoardQuestions(initial, { order }, 'local');
  assert.deepEqual(model.parseConfig(ordered.configSource).entities.map((item) => item.id), ['third', 'internal', 'second']);
  assert.deepEqual(model.questionValue(initial, order), ['internal', 'second', 'third']);
  assert.equal(model.questionValue(initial, question('entities.missing.name', 'Ignored')), null);
  assert.equal(model.questionValue(initial, question('workspace.name', 'Ignored')), 'Current board');
  const workspace = model.applyBoardQuestions(initial, { workspace: question('workspace.future', null) }, 'local');
  assert.equal(model.parseConfig(workspace.configSource).workspace.future, undefined);
});

test('field choices renew timestamps, ignore unsupported answers and clear only equal values', () => {
  const base = bundle();
  const local = bundle(board({ Inbox: [a('Mine'), b(), c(), d()] }));
  const external = bundle(board({ Inbox: [a('Theirs'), b(), c(), d()] }));
  const conflict = merge(base, local, external).conflicts[0];
  const first = model.reconcileBoardQuestions({ bundle: local, external, conflicts: [conflict], incoming: true,
    when: { localChanged: 10, remoteChanged: 20 } });
  const newer = { ...local, boardSource: local.boardSource.replace('Mine', 'Mine again') };
  const other = { ...external, boardSource: external.boardSource.replace('Theirs', 'Theirs again') };
  const updated = model.reconcileBoardQuestions({ bundle: newer, external: other, conflicts: [conflict], pending: first.questions,
    incoming: true, when: { localChanged: 30, remoteChanged: 40 } });
  assert.equal(updated.questions[conflict.id].localChanged, 30);
  assert.equal(updated.questions[conflict.id].remoteChanged, 40);
  assert.deepEqual(model.chooseBoardQuestions(newer, updated.questions, {}).questions, updated.questions);
  assert.deepEqual(model.chooseBoardQuestions(newer, updated.questions, { [conflict.id]: 'both' }).questions, updated.questions);
  assert.equal(model.chooseBoardQuestions(newer, updated.questions, 'keep').questions[conflict.id], undefined);
  assert.equal(model.chooseBoardQuestions(newer, updated.questions, 'delete').bundle.boardSource, other.boardSource);
  const same = model.reconcileBoardQuestions({ bundle: newer, external: newer, pending: updated.questions, incoming: true });
  assert.deepEqual(same.questions, {});
});

test('field values preserve known details and let raw and diagram-picture decisions clear independently', () => {
  const base = bundle(board({ Inbox: [a('Alpha', [
    ['Description', 'Keep me'], ['Diagram picture', 'off'], ['Future', 'old'],
  ]), b(), c(), d()] }));
  const field = (name, local) => ({ id: `ticket:AO-001:${name}`, scope: 'ticket', kind: 'field', ticketId: 'AO-001', field: name, local });
  const raw = field('details', ['    - **Future:** new']);
  assert.deepEqual(model.questionValue(base, raw), ['    - **Future:** old']);
  const changed = model.applyBoardQuestions(base, { [raw.id]: raw }, 'local');
  const card = model.findCard(model.parseBoard(changed.boardSource), 'AO-001').card;
  assert.equal(card.detailValues.description, 'Keep me');
  assert.equal(card.detailValues.diagramPicture, 'off');
  assert.deepEqual(model.questionValue(changed, raw), ['    - **Future:** new']);
  const cleared = model.applyBoardQuestions(changed, { [raw.id]: field('details', []) }, 'local');
  assert.deepEqual(model.questionValue(cleared, raw), []);
  assert.equal(model.findCard(model.parseBoard(cleared.boardSource), 'AO-001').card.detailValues.description, 'Keep me');
  const missing = model.applyBoardQuestions(cleared, { [raw.id]: field('details', null) }, 'local');
  assert.equal(missing.boardSource, cleared.boardSource);
  const picture = field('diagramPicture', '');
  assert.equal(model.questionValue(base, picture), 'off');
  const hidden = model.applyBoardQuestions(base, { [picture.id]: picture }, 'local');
  assert.equal(model.questionValue(hidden, picture), '');
  assert.equal(model.findCard(model.parseBoard(hidden.boardSource), 'AO-001').card.detailValues.diagramPicture, undefined);
  assert.equal(model.questionValue(hidden, field('not-a-field', 'ignored')), null);
  assert.equal(model.fieldQuestion({ id: 'ticket:AO-001:order', scope: 'ticket', kind: 'field', field: 'order' }), false);
  assert.equal(model.fieldQuestion({ id: 'ticket:AO-001:id', scope: 'ticket', kind: 'id-collision', field: 'id' }), false);
  assert.equal(model.fieldQuestion({ id: 'bundle:invalid', scope: 'bundle', kind: 'bundle-invalid' }), false);
  assert.equal(model.fieldQuestion({ id: 'config:entities.internal.name', scope: 'config', kind: 'field' }), true);
  const column = field('column', 'doing');
  assert.equal(model.questionValue(base, column), 'inbox');
  const moved = model.applyBoardQuestions(base, { [column.id]: column }, 'local');
  assert.deepEqual(ids(moved.boardSource, 'doing'), ['AO-001']);
  assert.equal(model.applyBoardQuestions(base, { [column.id]: field('column', null) }, 'local').boardSource, base.boardSource);
  const absent = { ...field('title', 'Ignored'), ticketId: 'AO-099' };
  assert.equal(model.applyBoardQuestions(base, { [absent.id]: absent }, 'local').boardSource, base.boardSource);
  const current = model.findCard(model.parseBoard(base.boardSource), 'AO-001').card;
  const ticket = field('ticket', { ...current, title: 'Replacement' });
  assert.equal(model.findCard(model.parseBoard(model.applyBoardQuestions(base, { [ticket.id]: ticket }, 'local').boardSource), 'AO-001').card.title, 'Replacement');
});

test('a configuration deletion keeps the changed entry and renumbering leaves unrelated configuration alone', () => {
  const base = bundle();
  const local = bundle(undefined, configChange(base.configSource, (config) => { config.people = []; }));
  const external = bundle(undefined, configChange(base.configSource, (config) => { config.people[0].name = 'External person'; }));
  const result = merge(base, local, external);
  assert.deepEqual(result.conflicts, []);
  assert.equal(model.parseConfig(result.bundle.configSource).people[0].name, 'External person');
  assert.deepEqual(model.renumberBoardQuestions({}, { 'AO-001': 'AO-009' }), {});
  const title = { id: 'ticket:AO-001:title', scope: 'ticket', kind: 'field', field: 'title', ticketId: 'AO-001', local: 'Mine' };
  assert.deepEqual(model.renumberBoardQuestions({ [title.id]: title }, { 'AO-002': 'AO-009' }), { [title.id]: title });
});

test('a project keeps a locally removed board title when the other side changes it', () => {
  const base = bundle();
  const configured = configChange(base.configSource, config => { config.workspace.boardTitle = 'Original title'; });
  const start = { ...base, configSource: configured };
  const local = { ...start, configSource: configChange(configured, config => { delete config.workspace.boardTitle; }) };
  const external = { ...start, configSource: configChange(configured, config => { config.workspace.boardTitle = 'Their title'; }) };
  const merged = model.mergeBoardBundles({ base: start, local, external, project: true });
  assert.equal(merged.conflicts.length, 1);
  assert.equal(merged.conflicts[0].field, 'workspace.boardTitle');
  assert.equal(model.parseConfig(merged.bundle.configSource).workspace.boardTitle, undefined);
  const manual = merge(start, local, external);
  assert.equal(manual.conflicts[0].field, 'workspace.boardTitle');
  assert.equal(manual.conflicts[0].local, undefined);
  assert.equal(manual.conflicts[0].external, 'Their title');
});

test('a column question uses the actual column even when a moved or restored card has no column field', () => {
  const base = bundle();
  const board = model.parseBoard(base.boardSource);
  const field = { id: 'ticket:AO-001:column', scope: 'ticket', kind: 'field', field: 'column', ticketId: 'AO-001' };
  const found = model.findCard(board, 'AO-001');
  delete found.card.columnId;
  assert.equal(model.questionValue({ board }, field), 'inbox');
  model.moveCard(board, 'AO-001', 'done');
  assert.equal(model.questionValue({ board }, field), 'done');
  const moved = model.findCard(board, 'AO-001');
  delete moved.card.columnId;
  assert.equal(model.questionValue({ board }, field), 'done');
  moved.column.cards.splice(moved.cardIndex, 1);
  assert.equal(model.questionValue({ board }, field), null);
  board.columns.find((column) => column.id === 'next').cards.push(moved.card);
  assert.equal(model.questionValue({ board }, field), 'next');
  moved.card.checked = false;
  const restored = model.reconcileBoardQuestions({ bundle: { ...base, boardSource: model.serializeBoard(board) }, pending: { [field.id]: { ...field, local: null, external: 'inbox' } } });
  assert.equal(restored.questions[field.id].local, 'next');
});

test('a waiting deletion retains its direction when both sides restore different versions', () => {
  const base = bundle();
  const local = bundle(board({ Inbox: [a(), b('My beta'), c(), d()] }));
  const external = bundle(board({ Inbox: [a(), c(), d()] }));
  const conflict = merge(base, local, external).conflicts[0];
  const pending = model.reconcileBoardQuestions({ bundle: local, external, conflicts: [conflict], incoming: true });
  const restored = bundle(board({ Inbox: [a(), b('Their restored beta'), c(), d()] }));
  const next = model.reconcileBoardQuestions({ bundle: local, external: restored, pending: pending.questions, incoming: true });
  assert.equal(next.questions[conflict.id].deleted, 'there');
  assert.equal(next.questions[conflict.id].external.title, 'Their restored beta');
  assert.equal(model.findCard(model.parseBoard(next.bundle.boardSource), 'AO-002').card.title, 'My beta');
  const same = model.reconcileBoardQuestions({ bundle: local, external: local, pending: next.questions, incoming: true });
  assert.deepEqual(same.questions, {});
});

test('competing ticket orders with a cycle keep the local order and preserve independent edits', () => {
  const base = bundle();
  const local = bundle(board({ Inbox: [b(), a(), d(), c()] }));
  const external = bundle(board({ Inbox: [a(), c(), b('External beta'), d()] }));
  const result = merge(base, local, external);
  assert.deepEqual(result.conflicts, []);
  assert.deepEqual(ids(result.bundle.boardSource), ['AO-002', 'AO-001', 'AO-004', 'AO-003']);
  assert.equal(model.findCard(model.parseBoard(result.bundle.boardSource), 'AO-002').card.title, 'External beta');
  const shorter = bundle(board({ Inbox: [a(), b()] }));
  const cycleLocal = bundle(board({ Inbox: [a(), c(), d(), b()] }));
  const cycleExternal = bundle(board({ Inbox: [a(), d(), c(), b()] }));
  const cycle = merge(shorter, cycleLocal, cycleExternal);
  assert.deepEqual(cycle.conflicts, []);
  assert.deepEqual(ids(cycle.bundle.boardSource), ['AO-001', 'AO-003', 'AO-004', 'AO-002']);
});

test('a sent board can arrive with another change and a deletion can arrive without a matching board', () => {
  const base = board({ Inbox: [a(), b()] });
  const sent = board({ Inbox: [a('Sent'), b()] });
  const external = board({ Inbox: [a('Sent'), b('Another change')] });
  assert.equal(model.arrivedBoard({ base, sent, external }), sent);
  assert.equal(model.arrivedBoard({ base, sent, external: base }), base);
  assert.equal(model.arrivedBoard({ base, sent, external: board({ Inbox: [a(), b('Another change')] }) }), base);
  const deleted = board({ Inbox: [b()] });
  assert.equal(model.arrivedBoard({ base, sent: deleted, external: board({ Inbox: [b('Another change')] }) }), deleted);
  assert.equal(model.arrivedBoard({ base, sent: deleted, external: base }), base);
});

test('a new ticket is acknowledged only when its own title and column arrived', () => {
  const base = board({ Inbox: [a()] });
  const sent = board({ Inbox: [a(), e()] });
  const same = board({ Inbox: [a(), e(), b('Another ticket')] });
  assert.equal(model.arrivedBoard({ base, sent, external: same }), sent);
  assert.equal(model.arrivedBoard({ base, sent, external: board({ Inbox: [a(), e('Different ticket')] }) }), base);
  assert.equal(model.arrivedBoard({ base, sent, external: base }), base);
  const moved = board({ Inbox: [a()], Next: [e()] });
  assert.equal(model.arrivedBoard({ base, sent: moved, external: moved }), moved);
  const unknown = model.reconfigureColumns(model.parseBoard(sent), [...model.parseConfig(fixtures.CURRENT_CONFIG).columns, { id: 'new', name: 'New' }]);
  model.moveCard(unknown, 'AO-005', 'new');
  const unknownSource = model.serializeBoard(unknown);
  assert.equal(model.arrivedBoard({ base, sent: unknownSource, external: unknownSource }), base);
  const shortened = model.reconfigureColumns(model.parseBoard(base), model.parseConfig(fixtures.CURRENT_CONFIG).columns.filter((column) => column.id !== 'next'));
  const shortenedBase = model.serializeBoard(shortened);
  const knownMove = board({ Next: [a()] });
  assert.equal(model.arrivedBoard({ base: shortenedBase, sent: knownMove, external: knownMove }), shortenedBase);
});

test('empty history is a valid base when external and local history rows diverge', () => {
  const base = bundle(board({ Inbox: [a()] }), fixtures.CURRENT_CONFIG, '');
  const local = { ...base, historySource: fixtures.HISTORY + event('AO-001', 'Local') };
  const external = { ...base, historySource: fixtures.HISTORY + event('AO-001', 'External') };
  const merged = model.mergeBoardBundles({ base, local, external, project: true });
  assert.deepEqual(model.parseHistory(merged.bundle.historySource).events.map((row) => row.title), ['External', 'Local']);
});

test('merges disjoint same-column reorders by stable neighbors without using numeric positions', () => {
  const base = bundle();
  const local = bundle(board({ Inbox: [b(), a(), c(), d()] }));
  const external = bundle(board({ Inbox: [a(), b(), d(), c()] }));
  const result = merge(base, local, external);

  assert.deepEqual(result.conflicts, []);
  assert.deepEqual(ids(result.bundle.boardSource), ['AO-002', 'AO-001', 'AO-004', 'AO-003']);
});

test('save plans retain the explicitly reordered ticket through disjoint external edits', () => {
  const base = bundle();
  const local = bundle(board({ Inbox: [b(), a(), c(), d()] }));
  const external = bundle(board({ Inbox: [a(), b(), c(), d('External title')] }));
  const request = {
    base, nextBoardSource: local.boardSource, nextConfigSource: local.configSource,
    saveBoard: true, saveConfig: false, merge: true, reorderedCardIds: ['AO-002'],
  };
  const staged = model.planBundleMergeSave({ request, current: external, at });
  assert.deepEqual(staged.conflicts, []);
  assert.deepEqual(ids(staged.bundle.boardSource), ['AO-002', 'AO-001', 'AO-003', 'AO-004']);
  assert.deepEqual(staged.events.map((event) => [event.card, event.event, event.from, event.to]),
    [['AO-002', 'moved', 'inbox', 'inbox']]);
  assert.equal(model.findCard(model.parseBoard(staged.bundle.boardSource), 'AO-004').card.title, 'External title');
  assert.equal(model.parseHistory(staged.bundle.historySource).events.at(-1).card, 'AO-002');
});

test('competing same-ticket reorders use the local placement without asking', () => {
  const base = bundle();
  const local = bundle(board({ Inbox: [d(), a(), b(), c()] }));
  const external = bundle(board({ Inbox: [a(), d(), b(), c()] }));
  const staged = model.planBundleMergeSave({
    request: {
      base, nextBoardSource: local.boardSource, nextConfigSource: local.configSource,
      saveBoard: true, saveConfig: false, merge: true, reorderedCardIds: ['AO-004'],
    },
    current: external,
    at,
  });
  assert.deepEqual(staged.conflicts, []);
  assert.deepEqual(staged.events.map((event) => [event.card, event.event]), [['AO-004', 'moved']]);
  assert.deepEqual(ids(staged.bundle.boardSource), ['AO-004', 'AO-001', 'AO-002', 'AO-003']);
});

test('reports competing columns but keeps the local placement in a column', () => {
  const base = bundle();
  const local = bundle(board({ Inbox: [b(), c(), d()], Doing: [a()] }));
  const external = bundle(board({ Inbox: [b(), c(), d()], Next: [a()] }));
  const moved = merge(base, local, external);
  assert.equal(moved.conflicts[0].id, 'ticket:AO-001:column');
  assert.equal(moved.conflicts[0].local, 'doing');
  assert.equal(moved.conflicts[0].external, 'next');

  const order = merge(base,
    bundle(board({ Inbox: [b(), a(), c(), d()] })),
    bundle(board({ Inbox: [b(), c(), a(), d()] })));
  assert.deepEqual(order.conflicts, []);
  assert.deepEqual(ids(order.bundle.boardSource), ['AO-002', 'AO-001', 'AO-003', 'AO-004']);
});

test('preserves delete versus edit on either side until an explicit decision', () => {
  const base = bundle();
  const edited = bundle(board({ Inbox: [a('Edited externally'), b(), c(), d()] }));
  const deleted = bundle(board({ Inbox: [b(), c(), d()] }));
  for (const [local, external] of [[deleted, edited], [edited, deleted]]) {
    const result = merge(base, local, external);
    assert.equal(result.conflicts.length, 1);
    assert.equal(result.conflicts[0].kind, 'delete-edit');
    assert.equal(result.conflicts[0].ticketId, 'AO-001');
    assert.equal(result.conflicts[0].field, 'ticket');
    assert.equal(model.findCard(model.parseBoard(result.bundle.boardSource), 'AO-001')?.card.title,
      external === edited ? 'Edited externally' : undefined);
    const kept = merge(base, local, external, { [result.conflicts[0].id]: 'keep-edited' });
    assert.equal(model.findCard(model.parseBoard(kept.bundle.boardSource), 'AO-001').card.title, 'Edited externally');
    const removed = merge(base, local, external, { [result.conflicts[0].id]: 'delete' });
    assert.equal(model.findCard(model.parseBoard(removed.bundle.boardSource), 'AO-001'), null);
  }
});

test('concurrent ID allocation keeps both tickets and renumbers the local proposal', () => {
  const base = bundle();
  const local = bundle(board({ Inbox: [a(), b(), c(), d(), e('Local proposal')] }));
  const external = bundle(board({ Inbox: [a(), b(), c(), d(), e('External proposal')] }));
  const result = merge(base, local, external);
  assert.deepEqual(result.conflicts, []);
  assert.equal(model.findCard(model.parseBoard(result.bundle.boardSource), 'AO-005').card.title, 'External proposal');
  assert.equal(model.findCard(model.parseBoard(result.bundle.boardSource), 'AO-006').card.title, 'Local proposal');
});

test('keep both allocates a new number and an explicit folder retry reuses its chosen number', () => {
  const base = bundle(board({ Inbox: [a(), b()] }));
  const local = bundle(board({ Inbox: [a(), b(), c('Mine')] }));
  const external = bundle(board({ Inbox: [a(), b(), c('Theirs')] }));
  const merged = model.mergeBoardBundles({ base, local, external, keepNewTickets: true });
  assert.deepEqual(merged.conflicts, []);
  assert.deepEqual(merged.renames, { 'AO-003': 'AO-004' });
  assert.deepEqual(model.parseBoard(merged.bundle.boardSource).columns[0].cards.map((card) => [card.id, card.title]),
    [['AO-001', 'Alpha'], ['AO-002', 'Beta'], ['AO-003', 'Theirs'], ['AO-004', 'Mine']]);
  const plan = model.planBundleMergeSave({ request: { base, nextBoardSource: local.boardSource,
    nextConfigSource: local.configSource, saveBoard: true, saveConfig: false, merge: true, keepNewTickets: true }, current: external, at });
  assert.deepEqual(plan.renames, merged.renames);
  assert.deepEqual(plan.conflicts, []);
  const again = model.mergeBoardBundles({ base, local, external: merged.bundle,
    resolutions: { 'ticket:AO-003:id': { choice: 'keep-both', renamedId: 'AO-004' } } });
  assert.deepEqual(again.conflicts, []);
  assert.equal(again.renames, undefined);
  assert.deepEqual(model.parseBoard(again.bundle.boardSource).columns[0].cards.map((card) => [card.id, card.title]),
    [['AO-001', 'Alpha'], ['AO-002', 'Beta'], ['AO-003', 'Theirs'], ['AO-004', 'Mine']]);
  assert.deepEqual(model.mergeBoardBundles({ base, local, external }).conflicts, []);
});

test('identical new tickets from two computers are not an ID collision', () => {
  const base = bundle();
  const next = bundle(board({ Inbox: [a(), b(), c(), d(), e('Same proposal')] }));
  const result = merge(base, next, next);
  assert.deepEqual(result.conflicts, []);
  assert.equal(model.findCard(model.parseBoard(result.bundle.boardSource), 'AO-005').card.title, 'Same proposal');
});

test('merges configuration fields and directories by stable ID, preserving unknown fields', () => {
  const base = bundle(undefined, fixtures.FUTURE_FIELDS_CONFIG);
  const local = bundle(undefined, configChange(base.configSource, (config) => {
    config.workspace.boardTitle = 'Local title';
    config.entities[0].color = '#123456';
  }));
  const external = bundle(undefined, configChange(base.configSource, (config) => {
    config.workspace.timezone = 'Europe/Paris';
    config.entities[0].name = 'External label';
  }));
  const result = merge(base, local, external);
  assert.deepEqual(result.conflicts, []);
  const config = model.parseConfig(result.bundle.configSource);
  assert.equal(config.workspace.boardTitle, 'Local title');
  assert.equal(config.workspace.timezone, 'Europe/Paris');
  assert.equal(config.entities[0].color, '#123456');
  assert.equal(config.entities[0].name, 'External label');
  assert.deepEqual(config.workspace.futureWorkspaceField, { mode: 'preserve' });
  assert.equal(config.futureBundleField, true);
});

test('reports overlapping configuration and completes an external reference without guessing its name', () => {
  const base = bundle();
  const local = bundle(undefined, configChange(base.configSource, (config) => { config.workspace.boardTitle = 'Local'; }));
  const external = bundle(undefined, configChange(base.configSource, (config) => { config.workspace.boardTitle = 'External'; }));
  assert.equal(merge(base, local, external).conflicts[0].id, 'config:workspace.boardTitle');

  const broken = bundle(board({ Inbox: [fixtures.card({ id: 'AO-001', title: 'Alpha', area: 'missing' }), b(), c(), d()] }));
  const invalid = merge(base, local, broken);
  assert.deepEqual(invalid.conflicts, []);
  assert.deepEqual(model.parseConfig(invalid.bundle.configSource).entities.find((item) => item.id === 'missing'),
    { id: 'missing', name: 'missing', color: '#7257b5' });
  const unreadable = merge(base, local, { ...broken, boardSource: 'broken' });
  assert.equal(unreadable.conflicts[0].kind, 'bundle-invalid');
  assert.match(unreadable.conflicts[0].message, /board/i);
});

test('preserves external history bytes and appends missing local rows without undoing a manual shortening', () => {
  const base = bundle();
  const local = bundle(undefined, undefined, fixtures.HISTORY + event('AO-001', 'Local'));
  const external = bundle(undefined, undefined, fixtures.HISTORY + event('AO-002', 'External', '2026-04-03T12:01:00.000Z'));
  const result = merge(base, local, external);
  assert.deepEqual(result.conflicts, []);
  assert.equal(result.bundle.historySource, external.historySource + event('AO-001', 'Local'));

  const rewritten = bundle(undefined, undefined, '# History\n\n## Events\n' + event('AO-009', 'Rewritten'));
  const historyBase = bundle(undefined, undefined, fixtures.HISTORY + event('AO-008', 'Original'));
  const shortened = merge(historyBase, historyBase, rewritten);
  assert.deepEqual(shortened.conflicts, []);
  assert.equal(shortened.bundle.historySource, rewritten.historySource);
  assert.deepEqual(merge(historyBase, historyBase, bundle()).conflicts, []);
  assert.equal(merge(historyBase, historyBase, bundle()).bundle.historySource, bundle().historySource);
});

test('a manually shortened external history is not restored by a concurrent local save', () => {
  const original = event('AO-008', 'Original');
  const base = bundle(undefined, undefined, fixtures.HISTORY + original);
  const external = bundle(undefined, undefined, fixtures.HISTORY + event('AO-009', 'External'));
  const local = bundle(undefined, undefined, fixtures.HISTORY + original + event('AO-001', 'Local'));
  const merged = merge(base, local, external);
  assert.deepEqual(model.parseHistory(merged.bundle.historySource).events.map((row) => row.title), ['External', 'Local']);
  assert.doesNotMatch(merged.bundle.historySource, /Original/);
  const formatted = bundle(undefined, undefined, fixtures.HISTORY + original.replace('    {', '    { '));
  assert.equal(merge(base, formatted, external).bundle.historySource, external.historySource);
});

test('planning an automatic save generates only local events and remains stable across repeated stages', () => {
  const base = bundle();
  const local = bundle(board({ Inbox: [a('Local title'), b(), c(), d()] }));
  const external = bundle(board({ Inbox: [a(), b('External beta'), c(), d()] }), undefined,
    fixtures.HISTORY + event('AO-002', 'External beta'));
  const request = { base, nextBoardSource: local.boardSource, nextConfigSource: local.configSource, saveBoard: true, saveConfig: false, merge: true };
  const result = model.planBundleMergeSave({ request, current: external, at });
  assert.deepEqual(result.conflicts, []);
  assert.equal(result.events.length, 1);
  assert.equal(result.events[0].card, 'AO-001');
  assert.equal(result.events[0].event, 'updated');
  assert.ok(result.bundle.historySource.startsWith(external.historySource));
  assert.equal(model.parseHistory(result.bundle.historySource).events.length, 2);
  const repeated = model.planBundleMergeSave({ request, current: external, at });
  assert.deepEqual(repeated.bundle, result.bundle);
  assert.deepEqual(repeated.events, result.events);
});

test('combines descriptions explicitly and preserves disjoint unsupported detail lines', () => {
  const base = bundle(board({ Inbox: [a('Alpha', [['Description', 'Original\n      continued'], ['Future', 'old']]), b(), c(), d()] }));
  const local = bundle(board({ Inbox: [a('Alpha', [['Description', 'Local\n      continued'], ['Future', 'old']]), b(), c(), d()] }));
  const external = bundle(board({ Inbox: [a('Alpha', [['Description', 'External\n      continued'], ['Future', 'external']]), b(), c(), d()] }));
  const result = merge(base, local, external);
  assert.equal(result.conflicts[0].id, 'ticket:AO-001:description');
  const combined = merge(base, local, external, {
    'ticket:AO-001:description': { choice: 'combine', value: 'Local\nExternal' },
  });
  assert.deepEqual(combined.conflicts, []);
  assert.equal(model.findCard(model.parseBoard(combined.bundle.boardSource), 'AO-001').card.detailValues.description, 'Local\nExternal');
  assert.match(combined.bundle.boardSource, /\*\*Future:\*\* external/);

  const unknownLocal = bundle(board({ Inbox: [a('Local title', [['Description', 'Original\n      continued'], ['Future', 'local']]), b(), c(), d()] }));
  const unknownExternal = bundle(board({ Inbox: [a('Alpha', [['Description', 'Original\n      continued'], ['Future', 'external']]), b(), c(), d()] }));
  const blank = (source) => source.replace('continued\n    - **Future', 'continued\n\n    - **Future');
  const blankBase = { ...base, boardSource: blank(base.boardSource) };
  unknownLocal.boardSource = blank(unknownLocal.boardSource);
  unknownExternal.boardSource = blank(unknownExternal.boardSource);
  const conflict = merge(blankBase, unknownLocal, unknownExternal);
  assert.equal(conflict.conflicts[0].field, 'details');
  assert.match(conflict.bundle.boardSource, /\*\*Future:\*\* external/);
  assert.match(merge(blankBase, unknownLocal, unknownExternal, { 'ticket:AO-001:details': 'local' }).bundle.boardSource, /\*\*Future:\*\* local/);
});

test('merges identical deletions and preserves a local deletion when external did not edit the ticket', () => {
  const base = bundle();
  const deleted = bundle(board({ Inbox: [b(), c(), d()] }));
  assert.deepEqual(merge(base, deleted, deleted).conflicts, []);
  assert.equal(model.findCard(model.parseBoard(merge(base, deleted, deleted).bundle.boardSource), 'AO-001'), null);
  assert.deepEqual(merge(base, deleted, base).conflicts, []);
  assert.equal(model.findCard(model.parseBoard(merge(base, base, deleted).bundle.boardSource), 'AO-001'), null);
  const editedElsewhere = bundle(board({ Inbox: [a(), b('Local beta'), c(), d()] }));
  assert.equal(model.findCard(model.parseBoard(merge(base, editedElsewhere, deleted).bundle.boardSource), 'AO-001'), null);
  assert.equal(model.findCard(model.parseBoard(merge(base, editedElsewhere, deleted).bundle.boardSource), 'AO-002').card.title, 'Local beta');
});

test('merges configuration directory deletions and asks only for concurrent names', () => {
  const base = bundle();
  const deleted = bundle(undefined, configChange(base.configSource, (config) => { config.people = []; }));
  const renamed = bundle(undefined, configChange(base.configSource, (config) => { config.people[0].name = 'External person'; }));
  const conflict = merge(base, deleted, renamed);
  assert.deepEqual(conflict.conflicts, []);
  assert.equal(model.parseConfig(conflict.bundle.configSource).people[0].name, 'External person');
  assert.equal(model.parseConfig(merge(base, deleted, base).bundle.configSource).people.length, 0);
  assert.equal(model.parseConfig(merge(base, base, deleted).bundle.configSource).people.length, 0);

  const local = bundle(undefined, configChange(base.configSource, (config) => {
    config.people.push({ id: 'new-person', name: 'Local person', color: '#123456' });
  }));
  const external = bundle(undefined, configChange(base.configSource, (config) => {
    config.people.push({ id: 'new-person', name: 'External person', color: '#654321' });
  }));
  const collision = merge(base, local, external);
  assert.equal(collision.conflicts[0].id, 'config:people.new-person.name');
  assert.equal(model.parseConfig(collision.bundle.configSource).people.at(-1).name, 'External person');

  const reverse = merge(base, renamed, deleted);
  assert.deepEqual(reverse.conflicts, []);
  assert.equal(model.parseConfig(reverse.bundle.configSource).people[0].name, 'External person');
  const added = bundle(undefined, configChange(base.configSource, (config) => {
    config.people.push({ id: 'added', name: 'Added', color: '#123456' });
  }));
  const disjoint = merge(base, renamed, added);
  assert.deepEqual(disjoint.conflicts, []);
  assert.deepEqual(model.parseConfig(disjoint.bundle.configSource).people.map((item) => item.name), ['External person', 'Added']);
});

test('aligns a local column rename with an external ticket edit and merges a new column safely', () => {
  const base = bundle();
  const renamedColumns = fixtures.CURRENT_COLUMNS.map((column) => column.id === 'inbox' ? { ...column, name: 'Incoming' } : column);
  const localBoard = model.reconfigureColumns(model.parseBoard(base.boardSource), renamedColumns);
  const local = bundle(model.serializeBoard(localBoard), configChange(base.configSource, (config) => { config.columns = renamedColumns; }));
  const external = bundle(board({ Inbox: [a('External title'), b(), c(), d()] }));
  const result = merge(base, local, external);
  assert.deepEqual(result.conflicts, []);
  assert.match(result.bundle.boardSource, /## Incoming/);
  assert.match(result.bundle.boardSource, /External title/);
  model.validateBundleSources(result.bundle.boardSource, result.bundle.configSource, result.bundle.historySource);

  const newColumns = [...fixtures.CURRENT_COLUMNS, { id: 'archive', name: 'Archive' }];
  const newBoard = model.reconfigureColumns(model.parseBoard(base.boardSource), newColumns);
  const added = bundle(model.serializeBoard(newBoard), configChange(base.configSource, (config) => { config.columns = newColumns; }));
  const withNew = merge(base, added, external);
  assert.deepEqual(withNew.conflicts, []);
  assert.equal(model.parseBoard(withNew.bundle.boardSource).columns.at(-1).id, 'archive');
  const externalNew = merge(base, external, added);
  assert.deepEqual(externalNew.conflicts, []);
  assert.equal(model.parseBoard(externalNew.bundle.boardSource).columns.at(-1).id, 'archive');
});

test('retains a delete versus move conflict when one side empties a column', () => {
  const base = bundle(board({ Inbox: [a(), b()] }));
  const deleted = bundle(board({}));
  const moved = bundle(board({ Inbox: [b()], Doing: [a()] }));
  const result = merge(base, deleted, moved);
  assert.equal(result.conflicts[0].kind, 'delete-edit');
  assert.equal(model.findCard(model.parseBoard(result.bundle.boardSource), 'AO-001').card.columnId, 'doing');
  const editedAndReordered = bundle(board({ Inbox: [a('External edit'), b(), d(), c()] }));
  const localDelete = bundle(board({ Inbox: [b(), c(), d()] }));
  const overlap = merge(bundle(), localDelete, editedAndReordered);
  assert.equal(overlap.conflicts[0].kind, 'delete-edit');
  assert.equal(model.findCard(model.parseBoard(overlap.bundle.boardSource), 'AO-001').card.title, 'External edit');
});

test('competing configuration order silently prefers the local arrangement', () => {
  const initial = configChange(fixtures.CURRENT_CONFIG, (config) => {
    config.entities.push(
      { id: 'second', name: 'Second', color: '#123456' },
      { id: 'third', name: 'Third', color: '#654321' },
      { id: 'fourth', name: 'Fourth', color: '#abcdef' },
    );
  });
  const base = bundle(undefined, initial);
  const local = bundle(undefined, configChange(initial, (config) => {
    [config.entities[0], config.entities[1]] = [config.entities[1], config.entities[0]];
    config.entities.push({ id: 'local-new', name: 'Local new', color: '#123456' },
      { id: 'local-second', name: 'Local second', color: '#654321' });
  }));
  const external = bundle(undefined, configChange(initial, (config) => {
    [config.entities[1], config.entities[2]] = [config.entities[2], config.entities[1]];
  }));
  const result = merge(base, local, external);
  assert.deepEqual(result.conflicts, []);
  assert.deepEqual(model.parseConfig(result.bundle.configSource).entities.map((item) => item.id),
    ['second', 'internal', 'third', 'fourth', 'local-new', 'local-second']);
});

test('retains a removed column when a local ticket moved into it', () => {
  const base = bundle();
  const local = bundle(board({ Inbox: [b(), c(), d()], Next: [a()] }));
  const externalBoard = model.reconfigureColumns(model.parseBoard(base.boardSource),
    fixtures.CURRENT_COLUMNS.filter((column) => column.id !== 'next'));
  const external = bundle(model.serializeBoard(externalBoard), configChange(base.configSource, (config) => {
    config.columns = config.columns.filter((column) => column.id !== 'next');
  }));
  const result = merge(base, local, external);
  assert.deepEqual(result.conflicts, []);
  assert.deepEqual(ids(result.bundle.boardSource, 'next'), ['AO-001']);
  model.validateBundleSources(result.bundle.boardSource, result.bundle.configSource, result.bundle.historySource);
  const plan = model.planBundleMergeSave({
    request: { base, nextBoardSource: local.boardSource, nextConfigSource: local.configSource, saveBoard: true, saveConfig: false },
    current: external, at,
  });
  assert.equal(plan.safeChanges, true);
  assert.deepEqual(plan.changedFiles, ['BOARD.md', 'KANBAN-CONFIG.md', 'KANBAN-HISTORY.md']);
  assert.deepEqual(ids(plan.bundle.boardSource, 'next'), ['AO-001']);
});

test('retains a used person and never stages an invalid external bundle', () => {
  const base = bundle();
  const local = bundle(board({ Inbox: [a('Alpha', [['Assignee', 'alex-smith']]), b(), c(), d()] }));
  const external = bundle(undefined, configChange(base.configSource, (config) => { config.people = []; }));
  const result = merge(base, local, external);
  assert.deepEqual(result.conflicts, []);
  model.validateBundleSources(result.bundle.boardSource, result.bundle.configSource, result.bundle.historySource);
  assert.equal(model.parseConfig(result.bundle.configSource).people[0].id, 'alex-smith');
  const invalid = bundle('# Invalid\n');
  const plan = model.planBundleMergeSave({
    request: { base, nextBoardSource: local.boardSource, nextConfigSource: local.configSource, saveBoard: true, saveConfig: false },
    current: invalid, at,
  });
  assert.equal(plan.conflicts[0].kind, 'bundle-invalid');
  assert.equal(plan.safeChanges, false);
  assert.deepEqual(plan.events, []);
  assert.deepEqual(plan.changedFiles, []);
});

test('preserves raw history suffixes and accepts a shortened local ledger', () => {
  const base = bundle(undefined, undefined, fixtures.HISTORY + event('AO-008', 'Original'));
  const local = bundle(undefined, undefined, base.historySource + event('AO-001', 'Local'));
  const external = bundle(undefined, undefined, base.historySource + event('AO-002', 'External').trimEnd());
  const merged = merge(base, local, external);
  assert.equal(merged.bundle.historySource, external.historySource + '\n' + event('AO-001', 'Local'));
  const rewritten = bundle(undefined, undefined, fixtures.HISTORY + event('AO-008', 'Rewritten'));
  assert.deepEqual(merge(base, rewritten, base).conflicts, []);
  assert.equal(merge(base, rewritten, base).bundle.historySource, rewritten.historySource);
  assert.deepEqual(merge(base, rewritten, external).conflicts, []);
});

test('retains duplicate provenance and preserves an explicit renamed collision proposal', () => {
  const base = bundle();
  const localBoard = model.parseBoard(base.boardSource);
  model.duplicateCard(localBoard, 'AO-001');
  const local = bundle(model.serializeBoard(localBoard));
  const external = bundle(board({ Inbox: [a(), b('External beta'), c(), d()] }));
  const request = { base, nextBoardSource: local.boardSource, nextConfigSource: local.configSource,
    saveBoard: true, saveConfig: false, duplicateSources: { 'AO-005': 'AO-001' } };
  const plan = model.planBundleMergeSave({ request, current: external, at });
  assert.equal(plan.events[0].duplicatedFrom, 'AO-001');
  assert.equal(plan.events[0].card, 'AO-005');
  const deletedSource = bundle(board({ Inbox: [b(), c(), d()] }));
  const preservedProvenance = model.planBundleMergeSave({ request, current: deletedSource, at });
  assert.equal(preservedProvenance.events.find((item) => item.card === 'AO-005').duplicatedFrom, 'AO-001');

  const collisionExternal = bundle(board({ Inbox: [a(), b(), c(), d(), e('External')] }));
  const collisionLocal = bundle(board({ Inbox: [a(), b(), c(), d(), e('Local')] }));
  const collision = merge(base, collisionLocal, collisionExternal);
  assert.deepEqual(collision.conflicts, []);
  const resolved = merge(base, collisionLocal, collisionExternal);
  assert.equal(model.findCard(model.parseBoard(resolved.bundle.boardSource), 'AO-006').card.title, 'Local');
  const alreadyRenamed = bundle(board({ Inbox: [a(), b(), c(), d(), e('External'),
    fixtures.card({ id: 'AO-006', title: 'Local' })] }));
  const again = merge(base, alreadyRenamed, collisionExternal, {
    'ticket:AO-005:id': { choice: 'keep-both', renamedId: 'AO-006' },
  });
  assert.deepEqual(again.conflicts, []);
  assert.equal(model.findCard(model.parseBoard(again.bundle.boardSource), 'AO-006').card.title, 'Local');

  const historyBase = bundle(undefined, undefined, fixtures.HISTORY + event('AO-009', 'Historical'));
  const historyLocal = { ...collisionLocal, historySource: historyBase.historySource + event('AO-010', 'Local history') };
  const historyExternal = { ...collisionExternal, historySource: historyBase.historySource + event('AO-011', 'External history') };
  const historyCollision = merge(historyBase, historyLocal, historyExternal);
  assert.deepEqual(historyCollision.conflicts, []);
  const historyResolved = merge(historyBase, historyLocal, historyExternal);
  assert.equal(model.findCard(model.parseBoard(historyResolved.bundle.boardSource), 'AO-012').card.title, 'Local');
});

test('merges configuration-only changes and preserves unknown-field deletion without guessing', () => {
  const base = bundle(undefined, fixtures.FUTURE_FIELDS_CONFIG);
  const local = bundle(undefined, configChange(base.configSource, (config) => { delete config.futureBundleField; }));
  const external = bundle(board({ Inbox: [a('External title'), b(), c(), d()] }), configChange(base.configSource, (config) => {
    config.workspace.name = 'External workspace';
  }));
  const result = merge(base, local, external);
  assert.deepEqual(result.conflicts, []);
  assert.equal(Object.hasOwn(model.parseConfig(result.bundle.configSource), 'futureBundleField'), false);
  assert.equal(model.parseConfig(result.bundle.configSource).workspace.name, 'External workspace');
  const plan = model.planBundleMergeSave({ request: {
    base, nextBoardSource: base.boardSource, nextConfigSource: local.configSource, saveBoard: false, saveConfig: true,
  }, current: external, at });
  assert.deepEqual(plan.events, []);
  assert.match(plan.bundle.boardSource, /External title/);
  assert.deepEqual(plan.changedFiles, ['KANBAN-CONFIG.md']);
});

test('unknown configuration changes keep mine silently rather than asking', () => {
  const base = bundle(undefined, fixtures.FUTURE_FIELDS_CONFIG);
  const local = bundle(undefined, configChange(base.configSource, (config) => { config.futureBundleField = 'local'; }));
  const external = bundle(undefined, configChange(base.configSource, (config) => { config.futureBundleField = 'external'; }));
  const merged = merge(base, local, external);
  assert.deepEqual(merged.conflicts, []);
  assert.equal(model.parseConfig(merged.bundle.configSource).futureBundleField, 'local');
});

test('merges CRLF history without changing external bytes and handles an absent final newline', () => {
  const original = fixtures.HISTORY.replaceAll('\n', '\r\n');
  const base = bundle(undefined, undefined, original);
  const local = bundle(undefined, undefined, original + event('AO-001', 'Local').replaceAll('\n', '\r\n'));
  const external = bundle(board({ Inbox: [a('External title'), b(), c(), d()] }), undefined,
    original + event('AO-002', 'External').replaceAll('\n', '\r\n').trimEnd());
  const merged = merge(base, local, external);
  assert.equal(merged.bundle.historySource, external.historySource + '\r\n' + event('AO-001', 'Local').replaceAll('\n', '\r\n'));
  assert.equal(merge(base, local, bundle(board({ Inbox: [a('External title'), b(), c(), d()] }), undefined, original)).bundle.historySource, local.historySource);
  const plural = bundle(undefined, undefined, fixtures.HISTORY + event('AO-001', 'One') + event('AO-002', 'Two'));
  assert.match(model.describeBundleChanges(bundle(), plural).at(-1).message, /2 history events were/);
});

test('describes external deletion, movement, reorder, configuration and history without inventing an actor', () => {
  const base = bundle();
  const external = bundle(board({ Inbox: [c(), b()], Next: [a()] }), configChange(base.configSource, (config) => {
    config.workspace.name = 'External workspace';
  }), fixtures.HISTORY + event('AO-001', 'External title'));
  const changes = model.describeBundleChanges(base, external);
  assert.ok(changes.some((change) => change.kind === 'ticket-deleted' && change.ticketId === 'AO-004'));
  assert.ok(changes.some((change) => change.kind === 'ticket-moved' && change.column === 'next'));
  assert.ok(changes.some((change) => change.kind === 'column-reordered'));
  assert.ok(changes.some((change) => change.kind === 'config-changed'));
  assert.ok(changes.some((change) => change.kind === 'history-added'));
  assert.ok(changes.every((change) => !change.actor));
});

test('never drops tickets or chooses different output for identical concurrent orders', () => {
  function permutations(items) {
    if (!items.length) return [[]];
    return items.flatMap((item, index) => permutations(items.filter((_, candidate) => candidate !== index))
      .map((tail) => [item, ...tail]));
  }
  const tickets = [a(), b(), c(), d()];
  const base = bundle(board({ Inbox: tickets }));
  for (const local of permutations(tickets)) {
    for (const external of permutations(tickets)) {
      const result = merge(base, bundle(board({ Inbox: local })), bundle(board({ Inbox: external })));
      const ids = model.parseBoard(result.bundle.boardSource).columns[0].cards.map((card) => card.id).sort();
      assert.deepEqual(ids, ['AO-001', 'AO-002', 'AO-003', 'AO-004']);
      if (local.join() === external.join()) {
        assert.deepEqual(result.conflicts, []);
      }
    }
  }
});
