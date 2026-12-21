import test from 'node:test';
import assert from 'node:assert/strict';
import * as usageModule from '../skills/dsh-dispatcher/scripts/usage.mjs';

const { addUsage } = usageModule;
const EMPTY = {
  input: null,
  output: null,
  cacheRead: null,
  cacheInput: null,
  timedOutput: null,
  elapsedMs: null,
  context: null
};
const run = (...steps) => steps.reduce(
  (state, [usage, elapsedMs]) => addUsage(state, usage, elapsedMs),
  null
);

test('exports only addUsage and starts from an unknown aggregate', () => {
  assert.deepEqual(Object.keys(usageModule), ['addUsage']);
  for (const previous of [null, undefined]) {
    for (const usage of [{}, null, undefined]) {
      const state = addUsage(previous, usage, 10);
      assert.deepEqual(state, EMPTY);
      assert.deepEqual(Object.keys(state), [
        'input', 'output', 'cacheRead', 'cacheInput',
        'timedOutput', 'elapsedMs', 'context'
      ]);
    }
  }
});

test('accumulates complete input, output, context and timed pairs without mutating', () => {
  const step = Object.freeze({
    inputTokens: 100,
    cacheReadTokens: 40,
    cacheWriteTokens: 10,
    outputTokens: 25,
    totalTokens: 900,
    percent: 50
  });
  const first = addUsage(null, step, 120.5);
  assert.deepEqual(first, {
    input: 150,
    output: 25,
    cacheRead: 40,
    cacheInput: 150,
    timedOutput: 25,
    elapsedMs: 120.5,
    context: 175
  });

  const snapshot = structuredClone(first);
  const second = addUsage(first, { inputTokens: 50, outputTokens: 7, cost: 99 }, 80);
  assert.deepEqual(first, snapshot);
  assert.notEqual(second, first);
  assert.deepEqual(second, {
    input: 200,
    output: 32,
    cacheRead: 40,
    cacheInput: 150,
    timedOutput: 32,
    elapsedMs: 200.5,
    context: 57
  });
});

test('builds cache statistics only from steps with explicit cache reads and known input', () => {
  const unknown = addUsage(null, { cacheReadTokens: 7, outputTokens: 2 }, 3);
  assert.deepEqual(unknown, {
    input: null,
    output: 2,
    cacheRead: null,
    cacheInput: null,
    timedOutput: 2,
    elapsedMs: 3,
    context: null
  });

  const withRead = addUsage(unknown, { inputTokens: 10, cacheReadTokens: 5, outputTokens: 1 }, 4);
  assert.deepEqual(withRead, {
    input: 15,
    output: 3,
    cacheRead: 5,
    cacheInput: 15,
    timedOutput: 3,
    elapsedMs: 7,
    context: 16
  });

  const noInput = addUsage(withRead, { cacheReadTokens: 9, outputTokens: 1 }, 4);
  assert.deepEqual(noInput, {
    input: 15,
    output: 4,
    cacheRead: 5,
    cacheInput: 15,
    timedOutput: 4,
    elapsedMs: 11,
    context: null
  });

  const zeroRead = addUsage(noInput, { inputTokens: 8, cacheReadTokens: 0, outputTokens: 2 }, 5);
  assert.deepEqual(zeroRead, {
    input: 23,
    output: 6,
    cacheRead: 5,
    cacheInput: 23,
    timedOutput: 6,
    elapsedMs: 16,
    context: 10
  });

  const noRead = addUsage(zeroRead, { inputTokens: 4, outputTokens: 3 }, 6);
  assert.deepEqual(noRead, {
    input: 27,
    output: 9,
    cacheRead: 5,
    cacheInput: 23,
    timedOutput: 9,
    elapsedMs: 22,
    context: 7
  });
});

test('skips only the missing input or output value for each step', () => {
  const state = run(
    [{ inputTokens: 12, cacheReadTokens: 4, outputTokens: 8 }, 5],
    [{ inputTokens: 3 }, 10],
    [{ inputTokens: 6, cacheReadTokens: 2, outputTokens: 4 }, 20],
    [{ outputTokens: 5 }, 15]
  );
  assert.deepEqual(state, {
    input: 27,
    output: 17,
    cacheRead: 6,
    cacheInput: 24,
    timedOutput: 17,
    elapsedMs: 40,
    context: null
  });
});

test('distinguishes known zero from unknown across cumulative fields', () => {
  const zero = addUsage(null, { inputTokens: 0, cacheReadTokens: 0, outputTokens: 0 }, 2);
  assert.deepEqual(zero, {
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheInput: 0,
    timedOutput: 0,
    elapsedMs: 2,
    context: 0
  });

  const emptyStep = addUsage(zero, {}, 3);
  assert.deepEqual(emptyStep, {
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheInput: 0,
    timedOutput: 0,
    elapsedMs: 2,
    context: null
  });
});

test('accumulates timed output only for output counts paired with positive finite elapsed time', () => {
  const base = run([{ outputTokens: 5 }, 3]);
  assert.equal(base.timedOutput, 5);
  assert.equal(base.elapsedMs, 3);

  for (const elapsedMs of [undefined, 0, -2, Infinity, -Infinity, NaN, '4', null]) {
    const state = run([{ outputTokens: 5 }, 3], [{ outputTokens: 6 }, elapsedMs]);
    assert.equal(state.output, 11);
    assert.equal(state.timedOutput, 5);
    assert.equal(state.elapsedMs, 3);
  }

  const noOutput = addUsage(run([{ outputTokens: 0 }, 2.5]), { inputTokens: 5 }, 4);
  assert.equal(noOutput.output, 0);
  assert.equal(noOutput.timedOutput, 0);
  assert.equal(noOutput.elapsedMs, 2.5);
  assert.equal(noOutput.context, null);

  const zeroPair = addUsage(base, { outputTokens: 0 }, 4.5);
  assert.equal(zeroPair.timedOutput, 5);
  assert.equal(zeroPair.elapsedMs, 7.5);
});

test('ignores counts that are not non-negative safe integers', () => {
  const invalid = [-1, 1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1, '5', null, true, 5n];
  for (const inputTokens of invalid) {
    const state = addUsage(null, { inputTokens, outputTokens: 3 }, 2);
    assert.deepEqual(state, {
      input: null,
      output: 3,
      cacheRead: null,
      cacheInput: null,
      timedOutput: 3,
      elapsedMs: 2,
      context: null
    });
  }
  for (const outputTokens of invalid) {
    const state = addUsage(null, { inputTokens: 4, cacheReadTokens: 1, outputTokens }, 2);
    assert.deepEqual(state, {
      input: 5,
      output: null,
      cacheRead: 1,
      cacheInput: 5,
      timedOutput: null,
      elapsedMs: null,
      context: null
    });
  }

  const badCache = addUsage(
    null,
    { inputTokens: 4, cacheReadTokens: -1, cacheWriteTokens: 1.5, outputTokens: 2 },
    2
  );
  assert.deepEqual(badCache, {
    input: 4,
    output: 2,
    cacheRead: null,
    cacheInput: null,
    timedOutput: 2,
    elapsedMs: 2,
    context: 6
  });
});

test('reports context from the latest step instead of cumulative totals', () => {
  const complete = run(
    [{ inputTokens: 10, cacheReadTokens: 2, outputTokens: 3 }, 1],
    [{ inputTokens: 20, cacheWriteTokens: 5, outputTokens: 4 }, 1]
  );
  assert.equal(complete.context, 29);
  assert.equal(complete.input, 37);
  assert.equal(complete.output, 7);

  const incomplete = addUsage(complete, { inputTokens: 6 }, 1);
  assert.equal(incomplete.context, null);
  assert.equal(incomplete.input, 43);
  assert.equal(incomplete.output, 7);

  const zeroBoth = addUsage(incomplete, { inputTokens: 0, outputTokens: 0 }, 1);
  assert.equal(zeroBoth.context, 0);
});
