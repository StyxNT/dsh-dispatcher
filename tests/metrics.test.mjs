import test from 'node:test';
import assert from 'node:assert/strict';
import * as metricsModule from '../skills/dsh-dispatcher/scripts/metrics.mjs';

const { summarize } = metricsModule;
const KEYS = [
  'tasks', 'rounds', 'accepted', 'failureAccepted', 'running', 'revisions',
  'firstAccepted', 'firstReviewed', 'tokens', 'tokenRounds',
  'reviewTokens', 'cacheRead', 'cacheInput', 'input', 'output',
  'elapsedMs', 'overlapMs', 'approvalWaitMs', 'byRole'
];
const EMPTY = {
  tasks: 0,
  rounds: 0,
  accepted: 0,
  failureAccepted: 0,
  running: 0,
  revisions: 0,
  firstAccepted: 0,
  firstReviewed: 0,
  tokens: null,
  tokenRounds: 0,
  reviewTokens: null,
  cacheRead: null,
  cacheInput: null,
  input: null,
  output: null,
  elapsedMs: null,
  overlapMs: null,
  approvalWaitMs: null,
  byRole: {}
};

function round(overrides = {}) {
  return {
    id: 'task-1',
    attempt: 1,
    role: 'implement',
    status: 'reported',
    review: 'accept',
    started: '2025-01-01T00:00:00.000Z',
    finished: '2025-01-01T00:01:00.000Z',
    tokens: 100,
    usage: { input: 120, output: 30, cacheRead: 80, cacheInput: 120 },
    reviewTokens: 20,
    approvalWaitMs: 50,
    ...overrides
  };
}

test('exports only summarize and summarizes empty or invalid input safely', () => {
  assert.deepEqual(Object.keys(metricsModule), ['summarize']);
  for (const input of [[], null, undefined, {}, [null, 1, 'x', []], [{}]]) {
    const result = summarize(input, 1000);
    if (Array.isArray(input) && input.some(item => item && typeof item === 'object' && !Array.isArray(item))) {
      assert.deepEqual({ ...result, rounds: 0 }, EMPTY);
      assert.equal(result.rounds, 1);
    } else {
      assert.deepEqual(result, EMPTY);
    }
    assert.deepEqual(Object.keys(result), KEYS);
  }
});

test('uses every completed and running round but latest attempt for task states', () => {
  const rounds = [
    round({ id: 'a', attempt: 2, review: 'accept', status: 'reported' }),
    round({ id: 'a', attempt: 1, review: 'revise', status: 'reported' }),
    round({ id: 'b', attempt: 1, review: undefined, status: 'running', finished: undefined }),
    round({ id: 'c', attempt: 2, review: undefined, status: 'failed' }),
    round({ id: 'c', attempt: 1, review: 'accept' }),
    round({ id: 'd', attempt: 1, review: 'revise', status: 'reported' }),
    round({ id: 'e', attempt: 3, review: 'accept', status: 'reported' }),
    round({ id: 'e', attempt: 2, review: 'revise', status: 'reported' }),
    round({ id: 'e', attempt: 1, review: 'accept', status: 'reported' })
  ];
  const result = summarize(rounds, Date.parse('2025-01-01T00:02:00.000Z'));
  assert.equal(result.tasks, 5);
  assert.equal(result.rounds, 9);
  assert.equal(result.accepted, 2); // a and e
  assert.equal(result.running, 1); // b
  assert.equal(result.revisions, 3); // a1, d1, e2
  assert.equal(result.firstAccepted, 2); // c1 and e1
  assert.equal(result.firstReviewed, 4); // a1, c1, d1, e1
});

test('counts first-round reviewed items separately from latest acceptance', () => {
  const result = summarize([
    round({ id: 'reviser', attempt: 1, review: 'revise' }),
    round({ id: 'reviser', attempt: 2, review: 'accept' }),
    round({ id: 'first-ok', attempt: 1, review: 'accept' }),
    round({ id: 'first-ok', attempt: 2, review: 'revise' }),
    round({ id: 'pending', attempt: 1, review: undefined }),
    round({ id: 'failed', attempt: 1, status: 'failed', review: undefined })
  ]);
  assert.equal(result.accepted, 1); // first-ok latest is revise; reviser latest accept
  assert.equal(result.firstAccepted, 1);
  assert.equal(result.firstReviewed, 2);
  assert.equal(result.revisions, 2);
});

test('sums known tokens and counts token rounds without treating missing as zero', () => {
  const result = summarize([
    round({ id: 'a', attempt: 1, tokens: 0 }),
    round({ id: 'a', attempt: 2, tokens: 25 }),
    round({ id: 'b', attempt: 1, tokens: null }),
    round({ id: 'c', attempt: 1, tokens: -3 }),
    round({ id: 'd', attempt: 1, tokens: 1.5 }),
    round({ id: 'e', attempt: 1, tokens: undefined })
  ]);
  assert.equal(result.tokens, 25);
  assert.equal(result.tokenRounds, 2);
  assert.equal(summarize([round({ tokens: null })]).tokens, null);
  assert.equal(summarize([round({ tokens: null })]).tokenRounds, 0);
});

test('manual resolution counts once for the latest task without inflating first-pass results',()=>{
  const stats=summarize([round({id:'ok'}),round({id:'rechecked',status:'failed'}),
    round({id:'retry',status:'failed'}),round({id:'retry',attempt:2,review:undefined,status:'running'}),
    round({id:'cancelled',status:'cancelled'})]);
  assert.equal(stats.accepted,2);
  assert.equal(stats.failureAccepted,1);
  assert.equal(stats.firstAccepted,1);
  assert.equal(stats.firstReviewed,1);
});

test('aggregates review tokens and approval wait independently with null fallbacks', () => {
  const known = summarize([
    round({ id: 'a', attempt: 1, reviewTokens: 0, approvalWaitMs: 0 }),
    round({ id: 'a', attempt: 2, reviewTokens: 30, approvalWaitMs: 12.5 }),
    round({ id: 'b', attempt: 1, reviewTokens: null, approvalWaitMs: undefined }),
    round({ id: 'c', attempt: 1, reviewTokens: 5, approvalWaitMs: -1 })
  ]);
  assert.equal(known.reviewTokens, 35);
  assert.equal(known.approvalWaitMs, 12.5);

  const unknown = summarize([
    round({ id: 'old', attempt: 1, reviewTokens: null, approvalWaitMs: undefined })
  ]);
  assert.equal(unknown.reviewTokens, null);
  assert.equal(unknown.approvalWaitMs, null);
});

test('aggregates usage fields independently and keeps historical gaps null', () => {
  const result = summarize([
    round({
      id: 'a', attempt: 1, tokens: null,
      usage: { input: 100, output: null, cacheRead: 40, cacheInput: 100 }
    }),
    round({
      id: 'a', attempt: 2, tokens: 7,
      usage: { input: null, output: 9, cacheRead: -1, cacheInput: 'bad' }
    }),
    round({
      id: 'old', attempt: 1, tokens: 8,
      usage: null, reviewTokens: undefined
    }),
    round({
      id: 'zero', attempt: 1, tokens: null,
      usage: { input: 0, output: 0, cacheRead: 0, cacheInput: 0 }
    })
  ]);
  assert.equal(result.tokens, 15);
  assert.equal(result.tokenRounds, 2);
  assert.equal(result.input, 100);
  assert.equal(result.output, 9);
  assert.equal(result.cacheRead, 40);
  assert.equal(result.cacheInput, 100);

  const historical = summarize([
    round({ id: 'old', attempt: 1, tokens: 50, usage: null })
  ]);
  assert.equal(historical.tokens, 50);
  assert.equal(historical.tokenRounds, 1);
  assert.equal(historical.cacheRead, null);
  assert.equal(historical.cacheInput, null);
  assert.equal(historical.input, null);
  assert.equal(historical.output, null);
});

test('computes elapsed span and overlap against interval union for sequential and parallel rounds', () => {
  const at = seconds => new Date(Date.UTC(2025, 0, 1, 0, 0, seconds)).toISOString();
  const sequential = summarize([
    round({ id: 'a', attempt: 1, started: at(0), finished: at(10) }),
    round({ id: 'b', attempt: 1, started: at(20), finished: at(30) })
  ]);
  assert.equal(sequential.elapsedMs, 30000);
  assert.equal(sequential.overlapMs, 0);

  const parallel = summarize([
    round({ id: 'a', attempt: 1, started: at(0), finished: at(10) }),
    round({ id: 'b', attempt: 1, started: at(5), finished: at(15) }),
    round({ id: 'c', attempt: 1, started: at(8), finished: at(12) }),
    round({ id: 'd', attempt: 1, started: at(15), finished: at(20) })
  ]);
  assert.equal(parallel.elapsedMs, 20000);
  assert.equal(parallel.overlapMs, 9000); // (10+10+4+5) - union 20
});

test('uses now for running rounds and skips rounds without a known end', () => {
  const base = Date.UTC(2025, 0, 1, 0, 0, 0);
  const iso = ms => new Date(ms).toISOString();
  const rounds = [
    round({
      id: 'done', attempt: 1,
      started: iso(base), finished: iso(base + 10_000),
      status: 'reported'
    }),
    round({
      id: 'live', attempt: 1,
      started: iso(base + 5_000), finished: undefined,
      status: 'running', review: undefined
    }),
    round({
      id: 'legacy', attempt: 1,
      started: iso(base - 10_000), finished: undefined,
      status: 'interrupted', review: undefined
    })
  ];
  const result = summarize(rounds, base + 25_000);
  assert.equal(result.elapsedMs, 25_000);
  assert.equal(result.overlapMs, 5_000);
  assert.equal(result.running, 1);
  assert.equal(result.tasks, 3);

  const noTiming = summarize([
    round({ id: 'bad', attempt: 1, started: 'not-a-date', finished: 'also-bad' })
  ]);
  assert.equal(noTiming.elapsedMs, null);
  assert.equal(noTiming.overlapMs, null);

  const reversed = summarize([
    round({ id: 'rev', attempt: 1, started: iso(base + 10_000), finished: iso(base) })
  ]);
  assert.equal(reversed.elapsedMs, 0);
  assert.equal(reversed.overlapMs, 0);
});

test('groups only known roles and keeps role tokens nullable', () => {
  const result = summarize([
    round({ id: 'a', attempt: 1, role: 'implement', tokens: 10 }),
    round({ id: 'a', attempt: 2, role: 'implement', tokens: 5 }),
    round({ id: 'b', attempt: 1, role: 'review', tokens: null }),
    round({ id: 'c', attempt: 1, role: 'investigate', tokens: 0 }),
    round({ id: 'd', attempt: 1, role: '__proto__', tokens: 99 }),
    round({ id: 'e', attempt: 1, role: 'constructor', tokens: 99 }),
    round({ id: 'f', attempt: 1, role: 'unknown-role', tokens: 99 })
  ]);
  assert.deepEqual(result.byRole, {
    investigate: { rounds: 1, tokens: 0 },
    implement: { rounds: 2, tokens: 15 },
    review: { rounds: 1, tokens: null }
  });
  assert.deepEqual(Object.keys(result.byRole), ['investigate', 'review', 'implement']);
  assert.equal(result.tokens, 312);
  assert.equal(result.tokenRounds, 6);
  for (const [role, value] of Object.entries(result.byRole)) {
    assert.ok(['investigate', 'review', 'implement', 'test'].includes(role));
    assert.deepEqual(Object.keys(value), ['rounds', 'tokens']);
    assert.equal(typeof value.rounds, 'number');
    assert.ok(value.tokens === null || typeof value.tokens === 'number');
  }
  assert.equal(Object.prototype.hasOwnProperty.call(result.byRole, '__proto__'), false);
  assert.equal(Object.getPrototypeOf(result.byRole), Object.prototype);
});

test('does not mutate input and outputs only flat primitives or role maps', () => {
  const input = Object.freeze([
    Object.freeze(round({
      id: 'a', attempt: 1,
      usage: Object.freeze({ input: 5, output: 2, cacheRead: 1, cacheInput: 5 })
    }))
  ]);
  const first = summarize(input, 123456);
  const second = summarize(input, 123456);
  assert.deepEqual(first, second);
  assert.notEqual(first, second);
  assert.notEqual(first.byRole, second.byRole);
  for (const key of KEYS) {
    if (key === 'byRole') continue;
    assert.ok(first[key] === null || typeof first[key] === 'number', key);
    assert.ok(Number.isFinite(first[key]) || first[key] === null, key);
  }
});
