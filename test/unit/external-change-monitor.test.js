'use strict';

const assert = require('node:assert/strict');
const { describe, test } = require('node:test');
const { setImmediate } = require('node:timers');

const storage = require('../../src/webview/storage-contract.js');

const QUIET_MS = 100;
const STABILITY_MS = 50;
const MAX_WAIT_MS = 1000;

function flush() {
  return new Promise((resolve) => setImmediate(resolve));
}

// A deterministic clock: timers only fire when a test advances virtual time,
// and pending promise work is drained before each timer runs.
function createClock() {
  let now = 0;
  let nextId = 0;
  const timers = new Map();
  return {
    setTimer(callback, delay) {
      nextId += 1;
      timers.set(nextId, { at: now + delay, callback });
      return nextId;
    },
    clearTimer(handle) {
      timers.delete(handle);
    },
    async advance(ms) {
      const target = now + ms;
      for (;;) {
        await flush();
        const due = [...timers.entries()]
          .filter(([, timer]) => timer.at <= target)
          .sort((left, right) => left[1].at - right[1].at || left[0] - right[0])[0];
        if (!due) break;
        timers.delete(due[0]);
        now = due[1].at;
        due[1].callback();
      }
      now = target;
      await flush();
    },
    get pendingTimers() {
      return timers.size;
    },
  };
}

function bundle(boardSource = '# Board\n', configSource = '# Config\n', historySource = '# History\n') {
  return { boardSource, configSource, historySource };
}

function createHarness({ files = bundle(), read, ...options } = {}) {
  const clock = createClock();
  const disk = { ...files };
  const changes = [];
  const errors = [];
  const monitor = storage.createExternalChangeMonitor({
    read: read ?? (async () => ({ ...disk })),
    onChange: (change) => changes.push(change),
    onError: (failure) => errors.push(failure),
    quietMs: QUIET_MS,
    stabilityMs: STABILITY_MS,
    maxWaitMs: MAX_WAIT_MS,
    setTimer: clock.setTimer,
    clearTimer: clock.clearTimer,
    ...options,
  });
  return { clock, disk, changes, errors, monitor };
}

describe('external change monitor', () => {
  test('a burst of writes reports one stable change with the final content', async () => {
    const { clock, disk, changes, monitor } = createHarness();
    monitor.acknowledge(disk);

    for (let index = 1; index <= 5; index += 1) {
      disk.boardSource = `# Board\n\n- revision ${index}\n`;
      monitor.notify('BOARD.md');
      await clock.advance(40);
    }
    await clock.advance(QUIET_MS + STABILITY_MS);

    assert.equal(changes.length, 1, 'A burst of five writes must settle into a single refresh.');
    assert.equal(changes[0].bundle.boardSource, '# Board\n\n- revision 5\n');
    assert.deepEqual(changes[0].fileNames, ['BOARD.md']);
  });

  test('never reports a file that is still being written', async () => {
    const states = ['# Board\n\n- half', '# Board\n\n- half written', '# Board\n\n- complete\n'];
    let reads = 0;
    const { clock, changes, monitor } = createHarness({
      read: async () => bundle(states[Math.min(reads++, states.length - 1)]),
    });
    monitor.acknowledge(bundle());

    monitor.notify('BOARD.md');
    await clock.advance(QUIET_MS + STABILITY_MS * 3);

    assert.deepEqual(
      changes.map((change) => change.bundle.boardSource),
      ['# Board\n\n- complete\n'],
      'Only the content that two consecutive reads agree on may be reported.',
    );
  });

  test('drops notifications whose content matches the acknowledged bundle', async () => {
    const { clock, disk, changes, errors, monitor } = createHarness();
    monitor.acknowledge(disk);

    monitor.notify('KANBAN-CONFIG.md');
    await clock.advance(QUIET_MS + STABILITY_MS);

    assert.deepEqual(changes, [], 'An own save or a no-op touch must not trigger a refresh.');
    assert.deepEqual(errors, []);
  });

  test('names every file that differs from the acknowledged bundle', async () => {
    const { clock, disk, changes, monitor } = createHarness();
    monitor.acknowledge(disk);

    disk.configSource = '# Config\n\nchanged\n';
    disk.historySource = '# History\n\nappended\n';
    monitor.notify('KANBAN-CONFIG.md');
    await clock.advance(QUIET_MS + STABILITY_MS);

    assert.deepEqual(changes[0].fileNames, ['KANBAN-CONFIG.md', 'KANBAN-HISTORY.md']);
  });

  test('reports the notified files when no bundle was acknowledged yet', async () => {
    const { clock, changes, monitor } = createHarness();

    monitor.notify('BOARD.md');
    await clock.advance(QUIET_MS + STABILITY_MS);

    assert.deepEqual(changes[0].fileNames, ['BOARD.md']);
  });

  test('bounds the quiet period so steady notifications still refresh promptly', async () => {
    const { clock, disk, changes, monitor } = createHarness();
    monitor.acknowledge(disk);
    disk.boardSource = '# Board\n\n- touched by a watcher loop\n';

    for (let elapsed = 0; elapsed < MAX_WAIT_MS + STABILITY_MS; elapsed += QUIET_MS / 2) {
      monitor.notify('BOARD.md');
      await clock.advance(QUIET_MS / 2);
    }

    assert.equal(changes.length, 1, 'The deadline must start a read even while notifications continue.');
  });

  test('re-checks after a notification that arrives while settling', async () => {
    const { clock, disk, changes, monitor } = createHarness();
    monitor.acknowledge(disk);

    disk.boardSource = '# Board\n\n- first\n';
    monitor.notify('BOARD.md');
    await clock.advance(QUIET_MS + STABILITY_MS / 2);
    disk.configSource = '# Config\n\n- second\n';
    monitor.notify('KANBAN-CONFIG.md');
    await clock.advance(STABILITY_MS / 2 + QUIET_MS + STABILITY_MS * 3);

    assert.equal(changes.at(-1).bundle.configSource, '# Config\n\n- second\n');
    assert.equal(changes.at(-1).bundle.boardSource, '# Board\n\n- first\n');
  });

  test('keeps waiting while the content never settles, then reports the final state', async () => {
    let counter = 0;
    let writing = true;
    const { clock, changes, errors, monitor } = createHarness({
      read: async () => bundle(writing ? `# Board\n\n- ${counter++}\n` : '# Board\n\n- done\n'),
      maxAttempts: 2,
    });
    monitor.acknowledge(bundle());

    monitor.notify('BOARD.md');
    await clock.advance(QUIET_MS + STABILITY_MS * 2);
    assert.deepEqual(changes, [], 'A bundle that changes on every read must not be reported.');

    writing = false;
    await clock.advance(QUIET_MS + STABILITY_MS * 2);

    assert.deepEqual(changes.map((change) => change.bundle.boardSource), ['# Board\n\n- done\n']);
    assert.deepEqual(errors, []);
  });

  test('rides out a file that is briefly missing during an atomic replace', async () => {
    let reads = 0;
    const { clock, changes, errors, monitor } = createHarness({
      read: async () => {
        reads += 1;
        if (reads === 1) throw new storage.MissingBundleFileError('BOARD.md');
        return bundle('# Board\n\n- replaced\n');
      },
    });
    monitor.acknowledge(bundle());

    monitor.notify('BOARD.md');
    await clock.advance(QUIET_MS + STABILITY_MS * 2);

    assert.deepEqual(errors, []);
    assert.equal(changes.length, 1);
  });

  test('reports a persistent read failure once and recovers when the file returns', async () => {
    let missing = true;
    const { clock, disk, changes, errors, monitor } = createHarness({
      read: async () => {
        if (missing) throw new storage.MissingBundleFileError('KANBAN-CONFIG.md');
        return { ...disk };
      },
      maxAttempts: 2,
    });
    monitor.acknowledge(disk);

    monitor.notify('KANBAN-CONFIG.md');
    await clock.advance(QUIET_MS + STABILITY_MS * 2);

    assert.equal(errors.length, 1);
    assert.ok(errors[0].error instanceof storage.MissingBundleFileError);
    assert.deepEqual(errors[0].fileNames, ['KANBAN-CONFIG.md']);

    // Restoring the identical content must still refresh, because the
    // board is showing the failure rather than the acknowledged bundle.
    missing = false;
    monitor.notify('KANBAN-CONFIG.md');
    await clock.advance(QUIET_MS + STABILITY_MS);

    assert.equal(changes.length, 1);
    assert.deepEqual(changes[0].bundle, disk);
  });

  test('defers settling while the host holds its own write', async () => {
    const { clock, disk, changes, monitor } = createHarness();
    monitor.acknowledge(disk);

    const release = monitor.hold();
    disk.boardSource = '# Board\n\n- own write\n';
    monitor.notify('BOARD.md');
    await clock.advance(MAX_WAIT_MS * 2);
    assert.deepEqual(changes, [], 'No refresh may be reported while the host is writing.');

    monitor.acknowledge(disk);
    release();
    release();
    await clock.advance(QUIET_MS + STABILITY_MS);

    assert.deepEqual(changes, [], 'An acknowledged own write must not be reported after release.');
  });

  test('reports an external edit that lands while a hold interrupts settling', async () => {
    const { clock, disk, changes, monitor } = createHarness();
    monitor.acknowledge(disk);

    disk.boardSource = '# Board\n\n- external\n';
    monitor.notify('BOARD.md');
    await clock.advance(QUIET_MS);
    const release = monitor.hold();
    await clock.advance(STABILITY_MS * 4);
    assert.deepEqual(changes, []);

    release();
    await clock.advance(QUIET_MS + STABILITY_MS);

    assert.equal(changes.length, 1);
    assert.equal(changes[0].bundle.boardSource, '# Board\n\n- external\n');
  });

  test('releasing without pending notifications schedules nothing', async () => {
    const { clock, monitor } = createHarness();

    monitor.hold()();

    assert.equal(clock.pendingTimers, 0);
  });

  test('stops reporting after disposal, including mid-settle', async () => {
    const { clock, disk, changes, monitor } = createHarness();
    monitor.acknowledge(disk);

    disk.boardSource = '# Board\n\n- late\n';
    monitor.notify('BOARD.md');
    await clock.advance(QUIET_MS);
    monitor.dispose();
    await clock.advance(STABILITY_MS * 4);
    monitor.notify('BOARD.md');
    await clock.advance(MAX_WAIT_MS);

    assert.deepEqual(changes, []);
    assert.equal(clock.pendingTimers, 0);
  });

  test('works with the platform timers by default', async () => {
    const changes = [];
    const monitor = storage.createExternalChangeMonitor({
      read: async () => bundle('# Board\n\n- default timers\n'),
      onChange: (change) => changes.push(change),
      onError: () => undefined,
      quietMs: 1,
      stabilityMs: 1,
    });
    monitor.notify('BOARD.md');
    monitor.notify('BOARD.md');
    const deadline = Date.now() + 2_000;
    while (changes.length === 0 && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    monitor.dispose();
    assert.equal(changes.length, 1);
  });
});
