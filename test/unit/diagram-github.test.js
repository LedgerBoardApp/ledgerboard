'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { checkoutDiagram } = require('../fixtures/diagram-fixtures');

test('GitHub host preserves ticket IDs and the local source and only saves explicit diagrams', async () => {
  const { createDiagramGithubHost } = await import('../../src/webview/diagram-github.mjs');
  const { writeDiagram, upgradeDocument, readDiagram } = await import('../../src/webview/diagram-codec.mjs');
  const source = writeDiagram(upgradeDocument(checkoutDiagram()));
  const saves = [];
  const host = createDiagramGithubHost({
    connect: async () => ({ login: 'fixture-user' }),
    save: async (...args) => { saves.push(args); return { name: 'checkout.ledgerdraw', path: 'diagrams/checkout.ledgerdraw', sha: 'fixture-sha' }; },
    disconnect: async () => {},
  });
  assert.equal((await host.handle({ type: 'diagramGithubSave', source })).ok, false);
  assert.equal((await host.handle({ type: 'diagramGithubConnect' })).login, 'fixture-user');
  const saved = await host.handle({ type: 'diagramGithubSave', repository: 'fixture/project', path: 'diagrams', branch: 'main', name: 'checkout.ledgerdraw', source });
  assert.equal(saved.ok, true);
  assert.equal(saves[0][0], 'fixture/project');
  assert.equal(saves[0][1], 'diagrams');
  assert.equal(saves[0][3], 'main');
  assert.deepEqual(readDiagram(saves[0][4]).document.tickets, ['AO-002']);
  assert.deepEqual(readDiagram(source).document.tickets, ['AO-002']);
  assert.equal((await host.handle({ type: 'diagramGithubSave', repository: 'fixture/project', path: 'diagrams', branch: 'main', name: 'checkout.ledgerdraw', source: '# BOARD.md' })).ok, false);
  assert.equal((await host.handle({ type: 'diagramGithubSave', repository: 'fixture/project', path: 'diagrams', branch: 'main', name: 'checkout.ledger.json', source })).code, 'invalid-file');
  assert.equal(saves.length, 1);
  assert.equal((await host.handle({ type: 'diagramGithubDisconnect' })).connected, false);
});

test('GitHub host preserves a replace conflict and reports a safe reconnect message', async () => {
  const { createDiagramGithubHost } = await import('../../src/webview/diagram-github.mjs');
  const { writeDiagram, upgradeDocument } = await import('../../src/webview/diagram-codec.mjs');
  const source = writeDiagram(upgradeDocument(checkoutDiagram()));
  const host = createDiagramGithubHost({
    connect: async () => ({ login: 'fixture-user' }),
    save: async () => { throw Object.assign(new Error('private provider details'), { code: 'exists', sha: 'fixture-sha' }); },
    read: async () => { throw Object.assign(new Error('private provider details'), { code: 'reconnect' }); },
    disconnect: async () => {},
  });
  await host.handle({ type: 'diagramGithubConnect' });
  const conflict = await host.handle({ type: 'diagramGithubSave', repository: 'fixture/project', path: '', branch: 'main', name: 'checkout.ledgerdraw', source });
  assert.equal(conflict.code, 'exists');
  assert.equal(conflict.sha, 'fixture-sha');
  assert.doesNotMatch(conflict.message, /private/);
  const read = await host.handle({ type: 'diagramGithubRead', repository: 'fixture/project', path: 'checkout.ledgerdraw', branch: 'main' });
  assert.equal(read.code, 'reconnect');
  assert.doesNotMatch(read.message, /private/);
});

test('GitHub host keeps availability, busy state and revocation recovery explicit', async () => {
  const { createDiagramGithubHost, DiagramGithubError } = await import('../../src/webview/diagram-github.mjs');
  const unavailable = createDiagramGithubHost(null);
  assert.deepEqual(await unavailable.handle({ type: 'diagramGithubStatus' }), {
    ok: true, available: false, connected: false, login: null, revokePending: false,
  });
  assert.equal((await unavailable.handle({ type: 'diagramGithubConnect' })).code, 'unavailable');
  let release;
  let revoke = 0;
  let connects = 0;
  const host = createDiagramGithubHost({
    connect: async () => {
      connects += 1;
      if (connects === 1) await new Promise((resolve) => { release = resolve; });
      return { login: 'fixture-user' };
    },
    disconnect: async () => {
      revoke += 1;
      if (revoke === 1) throw new Error('private revocation details');
    },
  });
  const pending = host.handle({ type: 'diagramGithubConnect' });
  assert.equal((await host.handle({ type: 'diagramGithubStatus' })).connected, false);
  assert.equal((await host.handle({ type: 'diagramGithubRepositories' })).code, 'error');
  release();
  assert.equal((await pending).login, 'fixture-user');
  assert.equal((await host.handle({ type: 'diagramGithubConnect' })).login, 'fixture-user');
  assert.equal(connects, 1);
  const failed = await host.handle({ type: 'diagramGithubDisconnect' });
  assert.equal(failed.code, 'revoke-failed');
  assert.equal(failed.revokePending, true);
  assert.doesNotMatch(failed.message, /private/);
  assert.equal((await host.handle({ type: 'diagramGithubConnect' })).revokePending, false);
  assert.equal(revoke, 2);
  assert.equal(connects, 2);
  assert.equal((await host.handle({ type: 'diagramGithubDisconnect' })).connected, false);
  assert.equal((await host.handle({ type: 'diagramGithubDisconnect' })).connected, false);
  await host.handle({ type: 'diagramGithubConnect' });
  await host.dispose();
  assert.equal((await host.handle({ type: 'diagramGithubStatus' })).available, false);
  assert.equal((await host.handle({ type: 'diagramGithubConnect' })).code, 'unavailable');
  assert.equal(new DiagramGithubError('unexpected').code, 'error');

  let login = '';
  const invalid = createDiagramGithubHost({ connect: async () => ({ login }) });
  assert.equal((await invalid.handle({ type: 'diagramGithubConnect' })).code, 'reconnect');
  login = 4;
  assert.equal((await invalid.handle({ type: 'diagramGithubConnect' })).code, 'reconnect');
  const broken = createDiagramGithubHost({
    connect: async () => {
      throw Object.defineProperty(new Error('provider failure'), 'code', { get() { throw new Error('broken broker error'); } });
    },
  });
  await assert.rejects(broken.handle({ type: 'diagramGithubConnect' }), /broken broker error/);
  assert.equal((await broken.handle({ type: 'diagramGithubStatus' })).connected, false);
  assert.equal((await broken.handle({ type: 'diagramGithubDisconnect' })).ok, true);
});

test('GitHub host lists repositories, validates opened files and defaults names by format', async () => {
  const { createDiagramGithubHost } = await import('../../src/webview/diagram-github.mjs');
  const { writeDiagram, upgradeDocument } = await import('../../src/webview/diagram-codec.mjs');
  const current = writeDiagram(upgradeDocument(checkoutDiagram()));
  const legacy = writeDiagram(checkoutDiagram());
  const calls = [];
  let file = { name: 'checkout.ledgerdraw', source: current };
  let sha = 'fixture-sha';
  const host = createDiagramGithubHost({
    connect: async () => ({ login: 'fixture-user' }),
    repositories: async () => [{ fullName: 'fixture/project' }],
    branches: async (repository) => { calls.push(['branches', repository]); return ['main']; },
    contents: async (...args) => { calls.push(['contents', ...args]); return []; },
    read: async (...args) => { calls.push(['read', ...args]); return file; },
    save: async (...args) => { calls.push(['save', ...args]); return sha ? { path: 'saved', sha } : {}; },
  });
  await host.handle({ type: 'diagramGithubConnect' });
  assert.deepEqual((await host.handle({ type: 'diagramGithubRepositories' })).repositories, [{ fullName: 'fixture/project' }]);
  assert.deepEqual((await host.handle({ type: 'diagramGithubBranches', repository: 'fixture/project' })).branches, ['main']);
  assert.deepEqual((await host.handle({ type: 'diagramGithubContents', repository: 'fixture/project', branch: 'main' })).entries, []);
  assert.deepEqual(calls[1], ['contents', 'fixture/project', '', 'main']);
  assert.equal((await host.handle({ type: 'diagramGithubRead', repository: 'fixture/project', path: 'checkout.ledgerdraw', branch: 'main' })).file.source, current);
  file = { name: 'checkout.ledger.json', source: legacy };
  assert.equal((await host.handle({ type: 'diagramGithubRead' })).file.source, legacy);
  file = { name: 4, source: current };
  assert.equal((await host.handle({ type: 'diagramGithubRead' })).code, 'invalid-file');
  file = { name: 'checkout.ledgerdraw', source: 'invalid' };
  assert.equal((await host.handle({ type: 'diagramGithubRead' })).code, 'invalid-diagram');
  const base = { type: 'diagramGithubSave', repository: 'fixture/project', branch: 'main', source: current };
  assert.equal((await host.handle(base)).name, 'checkout.ledgerdraw');
  assert.equal((await host.handle({ ...base, source: legacy })).name, 'checkout.ledger.json');
  assert.equal((await host.handle({ ...base, name: 4 })).code, 'invalid-file');
  assert.equal((await host.handle({ ...base, name: 'bad.txt' })).code, 'invalid-file');
  sha = null;
  assert.equal((await host.handle(base)).code, 'error');
  assert.equal((await host.handle({ type: 'diagramGithubUnknown' })).code, 'error');
});

test('GitHub host validates board bundles and preserves conflicts without exposing provider details', async () => {
  const { createDiagramGithubHost } = await import('../../src/webview/diagram-github.mjs');
  const bundle = { boardSource: '# Board', configSource: '# Config', historySource: '# History' };
  const revisions = { 'BOARD.md': 'fixture-sha' };
  const calls = [];
  let result = { bundle, revisions };
  let fail = false;
  const host = createDiagramGithubHost({
    connect: async () => ({ login: 'fixture-user' }),
    boardRead: async (...args) => {
      calls.push(['read', ...args]);
      return result;
    },
    boardSave: async (...args) => {
      calls.push(['save', ...args]);
      if (fail) throw Object.assign(new Error('private provider details'), { code: 'exists', revisions, missing: ['KANBAN-HISTORY.md'] });
      return { commit: 'fixture-commit' };
    },
  });
  assert.equal((await host.handle({ type: 'diagramGithubBoardRead' })).code, 'disconnected');
  await host.handle({ type: 'diagramGithubConnect' });
  assert.deepEqual(await host.handle({ type: 'diagramGithubBoardRead', repository: 'fixture/project', branch: 'main' }), {
    ok: true, available: true, connected: true, login: 'fixture-user', revokePending: false, bundle, revisions,
  });
  assert.deepEqual(calls[0], ['read', 'fixture/project', '', 'main']);
  result = { bundle: { boardSource: '# Board' } };
  assert.equal((await host.handle({ type: 'diagramGithubBoardRead' })).code, 'invalid-board');
  result = null;
  assert.equal((await host.handle({ type: 'diagramGithubBoardRead' })).code, 'invalid-board');
  assert.equal((await host.handle({ type: 'diagramGithubBoardSave' })).code, 'invalid-board');
  assert.equal((await host.handle({ type: 'diagramGithubBoardSave', bundle: { boardSource: '# Board' } })).code, 'invalid-board');
  assert.equal((await host.handle({ type: 'diagramGithubBoardSave', repository: 'fixture/project', path: 'boards', branch: 'main', bundle, expected: revisions })).commit, 'fixture-commit');
  assert.deepEqual(calls.at(-1), ['save', 'fixture/project', 'boards', 'main', bundle, revisions]);
  fail = true;
  const conflict = await host.handle({ type: 'diagramGithubBoardSave', bundle });
  assert.equal(conflict.code, 'exists');
  assert.deepEqual(conflict.revisions, revisions);
  assert.deepEqual(conflict.missing, ['KANBAN-HISTORY.md']);
  assert.doesNotMatch(conflict.message, /private/);
});
