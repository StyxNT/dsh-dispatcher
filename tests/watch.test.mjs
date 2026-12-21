import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter, getEventListeners } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { watchUntil } from '../skills/dsh-dispatcher/scripts/watch.mjs';

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function makeTempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'watch-until-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function unusedDir() {
  return path.resolve(os.tmpdir(), `watch-until-unused-${process.pid}`);
}

function createFakeWatch() {
  const calls = [];
  const watchers = [];
  const byDir = new Map();

  const watch = (dir, listener) => {
    calls.push(dir);
    const watcher = new EventEmitter();
    watcher.dir = dir;
    watcher.closeCalls = 0;
    watcher.closed = false;
    watcher.close = () => {
      watcher.closeCalls += 1;
      watcher.closed = true;
    };
    watcher.onFile = (eventType, ...args) => listener(eventType, ...args);
    watchers.push(watcher);
    byDir.set(dir, watcher);
    return watcher;
  };

  return { watch, calls, watchers, byDir };
}

test('returns an immediate probe result without registering watchers', async () => {
  const expected = { status: 'done' };
  let probes = 0;
  let watches = 0;

  const result = await watchUntil(
    [unusedDir()],
    () => {
      probes += 1;
      return expected;
    },
    {
      timeoutMs: 1_000,
      pollMs: 10_000,
      watch: () => {
        watches += 1;
        throw new Error('watch should not be called');
      },
    },
  );

  assert.equal(result, expected);
  assert.equal(probes, 1);
  assert.equal(watches, 0);
});

test('wakes for relevant filenames from any directory and ignores unrelated files', async (t) => {
  const dirA = makeTempDir(t);
  const dirB = makeTempDir(t);
  const dirs = [dirA, dirB];
  const triggers = [
    { dir: dirA, eventType: 'change', filename: 'state.json' },
    { dir: dirB, eventType: 'rename', filename: 'running.lock' },
    { dir: dirA, eventType: 'change', filename: 'cancel' },
    { dir: dirB, eventType: 'rename' },
  ];

  for (const trigger of triggers) {
    const fake = createFakeWatch();
    let ready = false;
    let probes = 0;

    const promise = watchUntil(
      dirs,
      () => {
        probes += 1;
        return ready ? { ready: true } : null;
      },
      { timeoutMs: 1_000, pollMs: 10_000, watch: fake.watch },
    );

    assert.deepEqual(fake.calls, dirs);
    assert.equal(probes, 2);

    const watcher = fake.byDir.get(trigger.dir);
    watcher.onFile('change', 'state.json.tmp');
    watcher.onFile('change', 'unrelated.txt');
    await delay(60);
    assert.equal(probes, 2);

    ready = true;
    if (trigger.filename === undefined) watcher.onFile(trigger.eventType);
    else watcher.onFile(trigger.eventType, trigger.filename);

    assert.deepEqual(await promise, { ready: true });
    assert.equal(probes, 3);
    for (const registered of fake.watchers) {
      assert.equal(registered.closeCalls, 1);
    }
  }
});

test('coalesces bursts without starving under continuous notifications', { timeout: 3_000 }, async (t) => {
  const dir = makeTempDir(t);
  const fake = createFakeWatch();
  let ready = false;
  let probes = 0;

  const promise = watchUntil(
    [dir],
    () => {
      probes += 1;
      return ready ? 'done' : null;
    },
    { timeoutMs: 2_000, pollMs: 5_000, watch: fake.watch },
  );

  const watcher = fake.byDir.get(dir);
  assert.equal(probes, 2);

  for (let index = 0; index < 20; index += 1) {
    watcher.onFile('change', 'state.json');
  }
  await delay(80);
  assert.equal(probes, 3);

  const beforeSpam = probes;
  const spam = setInterval(() => watcher.onFile('change', 'state.json'), 8);
  try {
    await delay(150);
  } finally {
    clearInterval(spam);
  }
  assert.ok(
    probes - beforeSpam >= 2,
    `expected probes during sustained events, got ${probes - beforeSpam}`,
  );

  ready = true;
  watcher.onFile('change', 'state.json');
  assert.equal(await promise, 'done');
});

test('falls back to polling when watch registration throws', { timeout: 3_000 }, async (t) => {
  const dir = makeTempDir(t);
  let ready = false;
  let probes = 0;
  let watchCalls = 0;
  const startedAt = Date.now();

  const promise = watchUntil(
    [dir],
    () => {
      probes += 1;
      return ready ? { via: 'poll' } : null;
    },
    {
      timeoutMs: 1_500,
      pollMs: 20,
      watch: () => {
        watchCalls += 1;
        throw new Error('watch unavailable');
      },
    },
  );

  assert.equal(watchCalls, 1);
  assert.equal(probes, 2);
  ready = true;

  assert.deepEqual(await promise, { via: 'poll' });
  assert.ok(Date.now() - startedAt < 800, 'expected the poll timer to resolve the wait');
  assert.equal(probes, 3);
});

test('falls back to polling after a watcher emits error', { timeout: 3_000 }, async (t) => {
  const dir = makeTempDir(t);
  const fake = createFakeWatch();
  let ready = false;
  let probes = 0;
  const startedAt = Date.now();

  const promise = watchUntil(
    [dir],
    () => {
      probes += 1;
      return ready ? 'recovered' : null;
    },
    { timeoutMs: 1_500, pollMs: 20, watch: fake.watch },
  );

  const watcher = fake.byDir.get(dir);
  assert.equal(probes, 2);
  watcher.emit('error', new Error('watch failed'));
  assert.equal(watcher.closeCalls, 1);
  ready = true;

  assert.equal(await promise, 'recovered');
  assert.ok(Date.now() - startedAt < 800, 'expected the poll timer to resolve the wait');
  assert.equal(probes, 3);

  watcher.emit('error', new Error('late error after cleanup'));
});

test('timeoutMs=0 performs only one probe and creates no watchers', async () => {
  let probes = 0;
  let watches = 0;

  const result = await watchUntil(
    [unusedDir()],
    () => {
      probes += 1;
      return null;
    },
    {
      timeoutMs: 0,
      pollMs: 10,
      watch: () => {
        watches += 1;
        return new EventEmitter();
      },
    },
  );

  assert.equal(result, null);
  assert.equal(probes, 1);
  assert.equal(watches, 0);
  await delay(40);
  assert.equal(probes, 1);
});

test('timeout runs a final probe, returns null if still pending, and closes watchers', { timeout: 2_000 }, async (t) => {
  const dir = makeTempDir(t);
  const fake = createFakeWatch();
  let probes = 0;

  const result = await watchUntil(
    [dir],
    () => {
      probes += 1;
      return null;
    },
    { timeoutMs: 35, pollMs: 10_000, watch: fake.watch },
  );

  assert.equal(result, null);
  assert.equal(probes, 3);
  assert.equal(fake.watchers[0].closeCalls, 1);
});

test('a successful final probe at timeout resolves with its value', { timeout: 2_000 }, async (t) => {
  const dir = makeTempDir(t);
  const fake = createFakeWatch();
  const expected = { finishedAtTimeout: true };
  let probes = 0;

  const result = await watchUntil(
    [dir],
    () => {
      probes += 1;
      return probes === 3 ? expected : null;
    },
    { timeoutMs: 30, pollMs: 10_000, watch: fake.watch },
  );

  assert.equal(result, expected);
  assert.equal(probes, 3);
  assert.equal(fake.watchers[0].closeCalls, 1);
});

test('a throwing final probe at timeout rejects and cleans up', { timeout: 2_000 }, async (t) => {
  const dir = makeTempDir(t);
  const fake = createFakeWatch();
  const boom = new Error('final probe failed');
  let probes = 0;

  await assert.rejects(
    watchUntil(
      [dir],
      () => {
        probes += 1;
        if (probes === 3) throw boom;
        return null;
      },
      { timeoutMs: 30, pollMs: 10_000, watch: fake.watch },
    ),
    (error) => error === boom,
  );

  assert.equal(probes, 3);
  assert.equal(fake.watchers[0].closeCalls, 1);
});

test('rejects without starting work when signal is already aborted', async () => {
  const controller = new AbortController();
  const reason = new Error('already aborted');
  controller.abort(reason);
  let probes = 0;
  let watches = 0;

  await assert.rejects(
    watchUntil(
      [unusedDir()],
      () => {
        probes += 1;
        return null;
      },
      {
        timeoutMs: 1_000,
        signal: controller.signal,
        watch: () => {
          watches += 1;
          return new EventEmitter();
        },
      },
    ),
    (error) => error === reason,
  );

  assert.equal(probes, 0);
  assert.equal(watches, 0);
});

test('aborting while waiting rejects with AbortError and releases resources', { timeout: 2_000 }, async (t) => {
  const dir = makeTempDir(t);
  const fake = createFakeWatch();
  const controller = new AbortController();
  let probes = 0;

  const promise = watchUntil(
    [dir],
    () => {
      probes += 1;
      return null;
    },
    {
      timeoutMs: 80,
      pollMs: 20,
      signal: controller.signal,
      watch: fake.watch,
    },
  );

  const watcher = fake.byDir.get(dir);
  assert.equal(probes, 2);
  assert.equal(getEventListeners(controller.signal, 'abort').length, 1);

  controller.abort();
  await assert.rejects(promise, (error) => {
    assert.equal(error.name, 'AbortError');
    return true;
  });

  assert.equal(watcher.closeCalls, 1);
  assert.equal(probes, 2);
  assert.equal(getEventListeners(controller.signal, 'abort').length, 0);

  watcher.onFile('change', 'state.json');
  await delay(120);
  assert.equal(probes, 2);
});

test('aborting with a custom reason rejects with that reason', async (t) => {
  const dir = makeTempDir(t);
  const fake = createFakeWatch();
  const controller = new AbortController();
  const reason = new Error('custom stop');

  const promise = watchUntil([dir], () => null, {
    timeoutMs: 1_000,
    pollMs: 1_000,
    signal: controller.signal,
    watch: fake.watch,
  });

  controller.abort(reason);
  await assert.rejects(promise, (error) => error === reason);
  assert.equal(fake.watchers[0].closeCalls, 1);
});

test('rejects when the immediate probe throws without registering watchers', async () => {
  const boom = new Error('initial probe failed');
  let watches = 0;

  await assert.rejects(
    watchUntil(
      [unusedDir()],
      () => {
        throw boom;
      },
      {
        timeoutMs: 1_000,
        watch: () => {
          watches += 1;
          return new EventEmitter();
        },
      },
    ),
    (error) => error === boom,
  );

  assert.equal(watches, 0);
});

test('rejects on a probe error while waiting and releases resources', { timeout: 2_000 }, async (t) => {
  const dir = makeTempDir(t);
  const fake = createFakeWatch();
  const controller = new AbortController();
  const boom = new Error('probe failed while waiting');
  let shouldThrow = false;
  let probes = 0;

  const promise = watchUntil(
    [dir],
    () => {
      probes += 1;
      if (shouldThrow) throw boom;
      return null;
    },
    {
      timeoutMs: 80,
      pollMs: 20,
      signal: controller.signal,
      watch: fake.watch,
    },
  );

  const watcher = fake.byDir.get(dir);
  assert.equal(probes, 2);
  assert.equal(getEventListeners(controller.signal, 'abort').length, 1);

  shouldThrow = true;
  watcher.onFile('rename', 'state.json');
  await assert.rejects(promise, (error) => error === boom);

  assert.equal(watcher.closeCalls, 1);
  assert.equal(getEventListeners(controller.signal, 'abort').length, 0);
  const probesAtFailure = probes;

  watcher.onFile('change', 'state.json');
  await delay(120);
  assert.equal(probes, probesAtFailure);
});

test('releases watchers, timers, and abort listeners on success', { timeout: 2_000 }, async (t) => {
  const dirA = makeTempDir(t);
  const dirB = makeTempDir(t);
  const fake = createFakeWatch();
  const controller = new AbortController();
  let ready = false;
  let probes = 0;

  const promise = watchUntil(
    [dirA, dirB],
    () => {
      probes += 1;
      return ready ? 'completed' : null;
    },
    {
      timeoutMs: 100,
      pollMs: 40,
      signal: controller.signal,
      watch: fake.watch,
    },
  );

  assert.equal(fake.watchers.length, 2);
  assert.equal(getEventListeners(controller.signal, 'abort').length, 1);

  ready = true;
  fake.byDir.get(dirA).onFile('change', 'cancel');
  assert.equal(await promise, 'completed');
  assert.equal(probes, 3);
  for (const watcher of fake.watchers) {
    assert.equal(watcher.closeCalls, 1);
  }
  assert.equal(getEventListeners(controller.signal, 'abort').length, 0);

  const probesAtResolution = probes;
  for (const watcher of fake.watchers) {
    watcher.onFile('change', 'state.json');
    watcher.emit('error', new Error('late watcher error'));
  }
  controller.abort();
  await delay(150);

  assert.equal(probes, probesAtResolution);
  for (const watcher of fake.watchers) {
    assert.equal(watcher.closeCalls, 1);
  }
});

test('wakes for a state.json rename through real fs.watch', { timeout: 4_000 }, async (t) => {
  const dir = makeTempDir(t);
  const statePath = path.join(dir, 'state.json');
  const tempPath = path.join(dir, '.state.json.tmp');
  const startedAt = Date.now();
  let ready = false;

  const promise = watchUntil(
    [dir],
    () => (ready ? { status: 'done' } : null),
    { timeoutMs: 1_200, pollMs: 10_000 },
  );

  await delay(30);
  fs.writeFileSync(tempPath, '{"status":"done"}\n');
  fs.renameSync(tempPath, statePath);
  ready = true;

  const result = await promise;
  assert.deepEqual(result, { status: 'done' });
  assert.ok(Date.now() - startedAt < 900, 'expected real fs.watch to wake the wait');
});
