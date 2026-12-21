import test from 'node:test';
import assert from 'node:assert/strict';
import { approvalHistory, sanitizeApprovals, MAX_APPROVALS } from '../skills/dsh-dispatcher/web/approvals.mjs';

const ID_A = '11111111-1111-4111-8111-111111111111';
const ID_B = '22222222-2222-4222-8222-222222222222';
const AT = '2026-01-02T03:04:05.000Z';
const T1 = '2026-01-02T03:04:06.000Z';
const T2 = '2026-01-02T03:04:07.000Z';
const T3 = '2026-01-02T03:04:08.000Z';
const T4 = '2026-01-02T03:04:09.000Z';
const T5 = '2026-01-02T03:04:10.000Z';

const row = (overrides = {}) => ({
  id: ID_A,
  tool: 'read_file',
  stage: 'auto',
  outcome: 'pending',
  by: 'auto',
  at: AT,
  updated: T1,
  event: 'start',
  ...overrides,
});

test('groups interleaved snapshots by id in first-seen order', () => {
  const events = [
    row({ id: ID_A, event: 'start', updated: T1 }),
    row({ id: ID_B, tool: 'run_cmd', event: 'start', updated: T1 }),
    row({ id: ID_A, event: 'auto_allow', outcome: 'allowed', updated: T2, risk: 'low' }),
    row({ id: ID_B, tool: 'run_cmd', stage: 'lead', by: 'lead', event: 'lead_wait', updated: T2 }),
    row({ id: ID_A, event: 'lead_wait', stage: 'lead', by: 'lead', updated: T3, risk: 'medium' }),
    row({ id: ID_A, event: 'escalate', stage: 'user', by: 'lead', updated: T4 }),
    row({ id: ID_A, event: 'allow', stage: 'user', outcome: 'allowed', by: 'user', updated: T5, risk: 'high' }),
    row({ id: ID_B, tool: 'run_cmd', stage: 'lead', outcome: 'allowed', by: 'lead', event: 'allow', updated: T3 }),
  ];

  assert.deepEqual(approvalHistory(events), [
    {
      tool: 'read_file', stage: 'user', outcome: 'allowed', by: 'user',
      at: AT, updated: T5, risk: 'high',
      steps: [
        { event: 'start', by: 'auto', updated: T1 },
        { event: 'auto_allow', by: 'auto', updated: T2, risk: 'low' },
        { event: 'lead_wait', by: 'lead', updated: T3, risk: 'medium' },
        { event: 'escalate', by: 'lead', updated: T4 },
        { event: 'allow', by: 'user', updated: T5, risk: 'high' },
      ],
    },
    {
      tool: 'run_cmd', stage: 'lead', outcome: 'allowed', by: 'lead',
      at: AT, updated: T3,
      steps: [
        { event: 'start', by: 'auto', updated: T1 },
        { event: 'lead_wait', by: 'lead', updated: T2 },
        { event: 'allow', by: 'lead', updated: T3 },
      ],
    },
  ]);
});

test('accepts every whitelisted event value', () => {
  const allowed = [
    'start', 'auto_allow', 'auto_ask', 'auto_deny', 'lead_wait', 'escalate',
    'allow', 'deny', 'blocked', 'unsafe', 'error', 'expired', 'cancelled',
  ];
  const events = allowed.map((event, i) => row({
    event,
    updated: `2026-01-02T03:05:${String(i + 10).padStart(2, '0')}.000Z`,
  }));
  const result = approvalHistory(events);
  assert.equal(result.length, 1);
  assert.deepEqual(result[0].steps.map(step => step.event), allowed);
});

test('outputs only public fields and strips ids and execution details', () => {
  const events = [
    row({
      event: 'start',
      command: 'cat /etc/shadow',
      args: ['--token=SUPER_SECRET'],
      reason: 'SUPER_SECRET_REASON',
      paths: ['/secret'],
    }),
    row({
      event: 'lead_wait',
      stage: 'lead',
      by: 'lead',
      updated: T2,
      risk: 'medium',
      command: 'SUPER_SECRET_CMD',
      args: ['SUPER_SECRET_ARG'],
      reason: 'SUPER_SECRET_REASON',
    }),
  ];
  const result = approvalHistory(events);
  assert.deepEqual(result, [{
    tool: 'read_file', stage: 'lead', outcome: 'pending', by: 'lead',
    at: AT, updated: T2, risk: 'medium',
    steps: [
      { event: 'start', by: 'auto', updated: T1 },
      { event: 'lead_wait', by: 'lead', updated: T2, risk: 'medium' },
    ],
  }]);
  assert.deepEqual(Object.keys(result[0]).sort(), [
    'at', 'by', 'outcome', 'risk', 'stage', 'steps', 'tool', 'updated',
  ]);
  for (const step of result[0].steps) {
    assert.ok(Object.keys(step).every(key => ['event', 'by', 'updated', 'risk'].includes(key)));
  }
  const json = JSON.stringify(result);
  for (const leaked of [ID_A, 'SUPER_SECRET', '/etc/shadow', '/secret', 'command', 'args', 'reason', 'paths']) {
    assert.equal(json.includes(leaked), false);
  }
});

test('discards malformed rows, invalid events, and mismatched follow-up snapshots', () => {
  const events = [
    null, undefined, 42, 'row', [], {},
    row({ id: ID_B, stage: 'bogus', event: 'start' }),
    row({ id: 'not-a-uuid', event: 'start' }),
    row({ tool: '-bad', event: 'start' }),
    row({ stage: 'admin', event: 'start' }),
    row({ outcome: 'approved', event: 'start' }),
    row({ by: 'root', event: 'start' }),
    row({ at: '2026-02-30T00:00:00Z', event: 'start' }),
    row({ at: '2026-01-02T03:04:05+24:00', event: 'start' }),
    row({ updated: 'not-a-time', event: 'start' }),
    row({ event: 'approved' }),
    row({ event: 'START' }),
    row({ event: '' }),
    row({ event: null }),
    row({ event: 7 }),
    row({ event: 'start', risk: 'critical', updated: T1 }),
    row({ tool: 'write_file', event: 'allow', outcome: 'allowed', by: 'user', updated: T2 }),
    row({ at: '2026-01-02T03:04:05.001Z', event: 'deny', outcome: 'rejected', by: 'user', updated: T2 }),
    row({ event: 'approve', outcome: 'allowed', updated: T2 }),
    row({
      event: 'auto_ask', stage: 'lead', by: 'lead', updated: T3,
      risk: 'extreme', extra: 'ignored',
    }),
  ];

  assert.deepEqual(approvalHistory(events), [{
    tool: 'read_file', stage: 'lead', outcome: 'pending', by: 'lead',
    at: AT, updated: T3,
    steps: [
      { event: 'start', by: 'auto', updated: T1 },
      { event: 'auto_ask', by: 'lead', updated: T3 },
    ],
  }]);
});

test('keeps more than 80 history steps without truncation', () => {
  const total = 95;
  const events = Array.from({ length: total }, (_, i) => row({
    event: i === 0 ? 'start' : 'lead_wait',
    stage: i === total - 1 ? 'user' : 'lead',
    by: i === total - 1 ? 'user' : 'lead',
    outcome: i === total - 1 ? 'allowed' : 'pending',
    updated: `2026-01-02T04:${String(Math.floor(i / 60)).padStart(2, '0')}:${String(i % 60).padStart(2, '0')}.000Z`,
  }));
  const result = approvalHistory(events);
  assert.equal(result.length, 1);
  assert.equal(result[0].steps.length, total);
  assert.equal(result[0].steps[0].event, 'start');
  assert.equal(result[0].steps[total - 1].event, 'lead_wait');
  assert.equal(result[0].updated, events[total - 1].updated);
  assert.equal(result[0].outcome, 'allowed');

  const many = Array.from({ length: 90 }, (_, i) => row({
    id: `${String(i).padStart(8, '0')}-1111-4111-8111-111111111111`,
    updated: `2026-01-02T05:${String(Math.floor(i / 60)).padStart(2, '0')}:${String(i % 60).padStart(2, '0')}.000Z`,
  }));
  assert.equal(approvalHistory(many).length, 90);
  assert.equal(MAX_APPROVALS, 80);
  assert.equal(sanitizeApprovals(many).length, 80);
});

test('returns an empty list for non-array input', () => {
  for (const value of [undefined, null, 'events', 42, true, {}, { length: 1 }]) {
    assert.deepEqual(approvalHistory(value), []);
  }
});
