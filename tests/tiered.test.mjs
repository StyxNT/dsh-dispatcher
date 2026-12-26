import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { approvalsCommand, createApprovals } from '../skills/dsh-dispatcher/scripts/approvals.mjs';

const FILE = 'example.txt';
const JUSTIFY = 'temporary-sample-write';
const HISTORY = 'approval-history-1.jsonl';

function fixture(t, { approval = 'tiered', permission = 'read-only', ...fields } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'tiered-review-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const sent = [];
  let now = Date.now();
  let stopped = false;
  let leaked = null;
  const job = {
    attempt: 1, status: 'running', approval, approvalVersion: 2, permission,
    approvals: [], started: new Date(now).toISOString(), timeout: 600, ...fields,
  };
  const broker = createApprovals({
    dir, job, now: () => now, cancelled: () => stopped,
    publish: () => {
      const state = JSON.stringify(job);
      for (const secret of [FILE, JUSTIFY, 'fictional', 'hunter2']) {
        if (state.includes(secret)) leaked = secret;
      }
    },
    send: message => sent.push(message),
  });
  t.after(() => assert.equal(leaked, null, `published state leaked ${leaked}`));
  const raw = message => {
    try { broker.message(message); return { thrown: false }; }
    catch (error) { return { thrown: true, error }; }
  };
  return {
    dir, job, sent, raw,
    cli: (...args) => approvalsCommand(dir, job, args),
    expire: (ms = 300001) => { now += ms; },
    cancel: () => { stopped = true; },
    ...broker,
  };
}

function escalationAction({ target = 'workspace-write', file = FILE, content = 'ok', justification = JUSTIFY } = {}) {
  return JSON.stringify({
    file_path: file,
    content,
    sandbox_permissions: target,
    justification,
  });
}

const plainAction = (file = FILE) => JSON.stringify({ file_path: file, content: 'ok' });

function startMessage({ id = randomUUID(), tool = 'write', target, action, ...extra } = {}) {
  return {
    type: 'start', id, tool,
    ...(target !== undefined ? { target } : {}),
    ...(action !== undefined ? { action } : {}),
    ...extra,
  };
}

function verdictMessage(id, { action, risk = 'low', decision = 'allow', hard = false, tokens = 11, ...extra } = {}) {
  return {
    type: 'verdict', id, risk, hard, decision, tokens,
    ...(action !== undefined ? { action } : {}),
    ...extra,
  };
}

function escalate(q, options = {}) {
  const {
    id = randomUUID(),
    target = 'workspace-write',
    action = escalationAction({ target }),
    risk = 'low',
    decision = 'allow',
    tokens = 11,
    hard = false,
    verdict = {},
  } = options;
  const started = q.raw(startMessage({ id, tool: 'write', target, action }));
  if (started.thrown) throw started.error;
  const decided = q.raw(verdictMessage(id, { action, risk, decision, tokens, hard, ...verdict }));
  if (decided.thrown) throw decided.error;
  q.poll();
  return { id, target, action, started, decided };
}

function pendingOf(q, id) {
  const row = q.cli().find(item => item.id === id);
  assert.ok(row, `expected pending request for ${id}`);
  assert.equal(typeof row.expires, 'string');
  assert.ok(Date.parse(row.expires) > Date.now(), 'pending request must not be expired');
  return row;
}

function nativePending(row, { stage = 'lead', target, risk, action }) {
  assert.equal(row.stage, stage);
  assert.equal(row.native, true);
  assert.equal(row.target, target);
  assert.equal(row.risk, risk);
  assert.equal(row.action, action);
}

function blocked(q, start, verdict, label) {
  const before = q.sent.length;
  const started = start ? q.raw(start) : { thrown: false };
  const decided = verdict ? q.raw(verdict) : { thrown: false };
  q.poll();
  const decisions = q.sent.slice(before);
  assert.equal(decisions.some(message => message.allow === true), false, `${label}: must not approve`);
  assert.deepEqual(q.cli(), [], `${label}: must not await manual approval`);
  for (const message of decisions) {
    assert.equal(message.type, 'decision', `${label}: decision type`);
    assert.equal(message.allow, false, `${label}: rejection only`);
  }
  assert.ok(started.thrown || decided.thrown || decisions.some(message => message.allow === false),
    `${label}: must throw or reject`);
  if (start?.id && !started.thrown && !decided.thrown) {
    const row = q.job.approvals.find(item => item.id === start.id);
    if (row) assert.notEqual(row.outcome, 'pending', `${label}: request must close`);
  }
  return { started, decided, decisions };
}

function assertNoLeak(q) {
  const path = join(q.dir, HISTORY);
  if (!existsSync(path)) {
    assert.equal(q.job.historyVersion ?? 0, 0);
    return;
  }
  const text = readFileSync(path, 'utf8');
  for (const secret of [FILE, JUSTIFY, 'sandbox_permissions', 'justification', 'fictional', 'hunter2', '.env']) {
    assert.equal(text.includes(secret), false, `journal leaked ${secret}`);
  }
  const lines = text.trim().split('\n');
  assert.equal(lines.length, q.job.historyVersion);
  for (const line of lines) {
    const event = JSON.parse(line);
    assert.equal(typeof event.event, 'string');
  }
}

test('tiered auto-approves low and medium allow escalations from read-only to workspace-write', t => {
  const q = fixture(t);
  const low = escalate(q, { risk: 'low', decision: 'allow', tokens: 12 });
  const medium = escalate(q, { risk: 'medium', decision: 'allow', tokens: 8 });
  assert.deepEqual(q.sent, [
    { type: 'decision', id: low.id, allow: true },
    { type: 'decision', id: medium.id, allow: true },
  ]);
  assert.deepEqual(q.cli(), []);
  assert.equal(q.job.reviewTokens, 20);
  for (const { id } of [low, medium]) {
    const row = q.job.approvals.find(item => item.id === id);
    assert.equal(row.outcome, 'allowed');
    assert.equal(row.by, 'auto');
  }
  assert.deepEqual(readdirSync(q.dir), [HISTORY]);
  assertNoLeak(q);
});

test('tiered medium deny waits for the lead, escalates to the user and binds one-shot decisions', t => {
  const q = fixture(t);
  const req = escalate(q, { risk: 'medium', decision: 'deny', tokens: 9 });
  assert.deepEqual(q.sent, []);
  assert.equal(q.job.reviewTokens, 9);
  const lead = pendingOf(q, req.id);
  nativePending(lead, { target: 'workspace-write', risk: 'medium', action: req.action });
  assert.equal(q.job.approvals.find(item => item.id === req.id).stage, 'lead');
  assert.throws(() => q.cli(req.id, 'user-allow'));
  const submitted = q.cli(req.id, 'allow');
  assert.equal(submitted.id, req.id);
  assert.equal(submitted.submitted, 'allow');
  assert.throws(() => q.cli(req.id, 'deny'));
  q.poll();
  assert.deepEqual(q.sent, [{ type: 'decision', id: req.id, allow: true }]);
  assert.equal(q.job.approvals.find(item => item.id === req.id).by, 'lead');
  assert.equal(q.job.approvals.find(item => item.id === req.id).outcome, 'allowed');
  assert.deepEqual(q.cli(), []);
  assert.throws(() => q.cli(req.id, 'allow'));

  const denied = escalate(q, { risk: 'medium', decision: 'deny' });
  nativePending(pendingOf(q, denied.id), { target: 'workspace-write', risk: 'medium', action: denied.action });
  q.cli(denied.id, 'deny');
  q.poll();
  assert.equal(q.sent.at(-1).id, denied.id);
  assert.equal(q.sent.at(-1).allow, false);
  assert.equal(q.job.approvals.find(item => item.id === denied.id).by, 'lead');
  assert.equal(q.job.approvals.find(item => item.id === denied.id).outcome, 'rejected');
  assert.deepEqual(q.cli(), []);

  const toUser = escalate(q, { risk: 'medium', decision: 'deny' });
  pendingOf(q, toUser.id);
  assert.throws(() => q.cli(toUser.id, 'user-allow'));
  q.cli(toUser.id, 'escalate');
  q.poll();
  const user = pendingOf(q, toUser.id);
  nativePending(user, { stage: 'user', target: 'workspace-write', risk: 'medium', action: toUser.action });
  assert.throws(() => q.cli(toUser.id, 'allow'));
  assert.throws(() => q.cli(toUser.id, 'escalate'));
  assert.equal(q.cli(toUser.id, 'user-allow').submitted, 'user-allow');
  assert.throws(() => q.cli(toUser.id, 'user-deny'));
  q.poll();
  assert.equal(q.sent.at(-1).id, toUser.id);
  assert.equal(q.sent.at(-1).allow, true);
  assert.equal(q.job.approvals.find(item => item.id === toUser.id).by, 'user');
  assert.equal(q.job.approvals.find(item => item.id === toUser.id).outcome, 'allowed');
  assert.throws(() => q.cli(toUser.id, 'user-allow'));

  const rejected = escalate(q, { risk: 'medium', decision: 'deny' });
  q.cli(rejected.id, 'escalate');
  q.poll();
  assert.equal(pendingOf(q, rejected.id).stage, 'user');
  q.cli(rejected.id, 'user-deny');
  q.poll();
  assert.equal(q.sent.at(-1).id, rejected.id);
  assert.equal(q.sent.at(-1).allow, false);
  assert.equal(q.job.approvals.find(item => item.id === rejected.id).by, 'user');
  assert.equal(q.job.approvals.find(item => item.id === rejected.id).outcome, 'rejected');
  assert.deepEqual(q.cli(), []);
  assert.deepEqual(readdirSync(q.dir), [HISTORY]);
  assertNoLeak(q);
});

test('tiered never auto-approves danger-full-access and always sends it to the lead', t => {
  const readOnly = fixture(t);
  const low = escalate(readOnly, { target: 'danger-full-access', risk: 'low', decision: 'allow' });
  assert.deepEqual(readOnly.sent, []);
  nativePending(pendingOf(readOnly, low.id), { target: 'danger-full-access', risk: 'low', action: low.action });
  readOnly.cli(low.id, 'allow');
  readOnly.poll();
  assert.deepEqual(readOnly.sent, [{ type: 'decision', id: low.id, allow: true }]);
  assert.equal(readOnly.job.approvals.find(item => item.id === low.id).by, 'lead');

  const deny = escalate(readOnly, { target: 'danger-full-access', risk: 'medium', decision: 'deny' });
  assert.equal(readOnly.sent.length, 1);
  nativePending(pendingOf(readOnly, deny.id), { target: 'danger-full-access', risk: 'medium', action: deny.action });
  readOnly.cli(deny.id, 'deny');
  readOnly.poll();
  assert.equal(readOnly.sent.at(-1).allow, false);
  assert.equal(readOnly.job.approvals.find(item => item.id === deny.id).outcome, 'rejected');

  const writable = fixture(t, { permission: 'workspace-write' });
  const medium = escalate(writable, { target: 'danger-full-access', risk: 'medium', decision: 'allow' });
  assert.deepEqual(writable.sent, []);
  nativePending(pendingOf(writable, medium.id), { target: 'danger-full-access', risk: 'medium', action: medium.action });
  writable.cli(medium.id, 'deny');
  writable.poll();
  assert.deepEqual(writable.sent, [{ type: 'decision', id: medium.id, allow: false }]);
  assert.equal(writable.job.approvals.find(item => item.id === medium.id).outcome, 'rejected');

  const high = escalate(writable, { target: 'danger-full-access', risk: 'high', decision: 'allow' });
  assert.equal(writable.sent.at(-1).id, high.id);
  assert.equal(writable.sent.at(-1).allow, false);
  assert.deepEqual(writable.cli(), []);
  assert.equal(writable.job.approvals.find(item => item.id === high.id).outcome, 'rejected');
  assertNoLeak(writable);
});

test('tiered rejects high risk, hard stops and malformed verdicts without manual overrides', t => {
  const q = fixture(t);
  const high = escalate(q, { risk: 'high', decision: 'allow' });
  assert.deepEqual(q.sent, [{ type: 'decision', id: high.id, allow: false }]);
  assert.deepEqual(q.cli(), []);
  assert.equal(q.job.approvals.find(item => item.id === high.id).outcome, 'rejected');

  for (const [label, options] of [
    ['hard stop low allow', { risk: 'low', decision: 'allow', hard: true }],
    ['hard stop medium allow', { risk: 'medium', decision: 'allow', hard: true }],
    ['unknown risk', { risk: 'unknown', decision: 'allow' }],
    ['low deny', { risk: 'low', decision: 'deny' }],
    ['null decision', { risk: 'medium', decision: null }],
    ['unknown decision', { risk: 'medium', decision: 'unknown' }],
  ]) {
    const id = randomUUID();
    const action = escalationAction();
    blocked(q,
      startMessage({ id, tool: 'write', target: 'workspace-write', action }),
      verdictMessage(id, { action, ...options }),
      label);
  }

  {
    const id = randomUUID();
    const action = escalationAction();
    blocked(q,
      startMessage({ id, tool: 'write', target: 'workspace-write', action }),
      { type: 'verdict', id, risk: 'low', decision: 'allow', tokens: 5, action },
      'missing hard');
  }

  {
    const id = randomUUID();
    const action = escalationAction();
    blocked(q,
      startMessage({ id, tool: 'write', target: 'workspace-write', action }),
      { type: 'verdict', id, risk: 'low', hard: false, decision: 'allow', tokens: 5 },
      'missing verdict action');
  }

  assert.ok(q.sent.every(message => message.allow === false));
  assert.deepEqual(q.cli(), []);
  assertNoLeak(q);
});

test('supervised sends ordinary and escalated calls to the lead for review', t => {
  const q = fixture(t, { approval: 'supervised' });

  const normalId = randomUUID();
  const normal = plainAction();
  assert.equal(q.raw(startMessage({ id: normalId, tool: 'read' })).thrown, false);
  assert.equal(q.raw(verdictMessage(normalId, {
    action: normal, risk: 'low', decision: 'allow', tokens: 7,
  })).thrown, false);
  q.poll();
  assert.deepEqual(q.sent, []);
  const normalPending = pendingOf(q, normalId);
  assert.equal(normalPending.stage, 'lead');
  assert.equal(normalPending.risk, 'low');
  assert.equal(normalPending.action, normal);
  assert.equal(Boolean(normalPending.native), false);
  assert.equal(normalPending.target, undefined);
  assert.equal(q.job.approvals.find(item => item.id === normalId).stage, 'lead');
  q.cli(normalId, 'escalate');
  q.poll();
  assert.equal(pendingOf(q, normalId).stage, 'user');
  q.cli(normalId, 'user-allow');
  q.poll();
  assert.deepEqual(q.sent, [{ type: 'decision', id: normalId, allow: true }]);
  assert.equal(q.job.approvals.find(item => item.id === normalId).by, 'user');

  const allowId = randomUUID();
  const allowAction = plainAction();
  q.raw(startMessage({ id: allowId, tool: 'write' }));
  q.raw(verdictMessage(allowId, { action: allowAction, risk: 'medium', decision: 'allow', tokens: 2 }));
  q.poll();
  assert.equal(q.sent.length, 1);
  const allowPending = pendingOf(q, allowId);
  assert.equal(allowPending.stage, 'lead');
  assert.equal(allowPending.risk, 'medium');
  assert.equal(allowPending.action, allowAction);
  assert.equal(Boolean(allowPending.native), false);
  assert.equal(allowPending.target, undefined);
  q.cli(allowId, 'allow');
  q.poll();
  assert.equal(q.sent.at(-1).id, allowId);
  assert.equal(q.sent.at(-1).allow, true);
  assert.equal(q.job.approvals.find(item => item.id === allowId).by, 'lead');

  const denyId = randomUUID();
  const denyAction = plainAction();
  q.raw(startMessage({ id: denyId, tool: 'write' }));
  q.raw(verdictMessage(denyId, { action: denyAction, risk: 'medium', decision: 'deny', tokens: 3 }));
  q.poll();
  assert.equal(q.sent.length, 2);
  const denyPending = pendingOf(q, denyId);
  assert.equal(denyPending.stage, 'lead');
  assert.equal(denyPending.risk, 'medium');
  assert.equal(denyPending.action, denyAction);
  assert.equal(Boolean(denyPending.native), false);
  assert.equal(denyPending.target, undefined);
  q.cli(denyId, 'deny');
  q.poll();
  assert.equal(q.sent.at(-1).id, denyId);
  assert.equal(q.sent.at(-1).allow, false);
  assert.equal(q.job.approvals.find(item => item.id === denyId).by, 'lead');
  assert.equal(q.job.approvals.find(item => item.id === denyId).outcome, 'rejected');

  const esc = escalate(q, { risk: 'low', decision: 'allow' });
  assert.equal(q.sent.length, 3);
  nativePending(pendingOf(q, esc.id), { target: 'workspace-write', risk: 'low', action: esc.action });
  q.cli(esc.id, 'allow');
  q.poll();
  assert.equal(q.sent.at(-1).id, esc.id);
  assert.equal(q.sent.at(-1).allow, true);
  assert.equal(q.job.approvals.find(item => item.id === esc.id).by, 'lead');

  const full = escalate(q, { target: 'danger-full-access', risk: 'low', decision: 'allow' });
  nativePending(pendingOf(q, full.id), { target: 'danger-full-access', risk: 'low', action: full.action });
  q.cli(full.id, 'deny');
  q.poll();
  assert.equal(q.sent.at(-1).id, full.id);
  assert.equal(q.sent.at(-1).allow, false);
  assert.equal(q.job.approvals.find(item => item.id === full.id).by, 'lead');
  assert.equal(q.job.approvals.find(item => item.id === full.id).outcome, 'rejected');

  const high = escalate(q, { risk: 'high', decision: 'allow' });
  assert.equal(q.sent.at(-1).id, high.id);
  assert.equal(q.sent.at(-1).allow, false);
  assert.deepEqual(q.cli(), []);
  assert.equal(q.job.approvals.find(item => item.id === high.id).outcome, 'rejected');

  const missingId = randomUUID();
  blocked(q,
    startMessage({ id: missingId, tool: 'read' }),
    { type: 'verdict', id: missingId, risk: 'low', hard: false, decision: 'allow', tokens: 1 },
    'supervised ordinary verdict without action');

  assert.deepEqual(q.cli(), []);
  assert.deepEqual(readdirSync(q.dir), [HISTORY]);
  assertNoLeak(q);
});

test('sensitive, malformed or oversized actions never auto-approve or reach the lead', t => {
  const q = fixture(t);
  const cases = [
    ['sensitive path', 'workspace-write', 'low',
      escalationAction({ target: 'workspace-write', file: '.env' })],
    ['password in content', 'workspace-write', 'medium',
      escalationAction({ target: 'workspace-write', content: 'password=hunter2' })],
    ['secret in justification', 'workspace-write', 'low',
      escalationAction({ target: 'workspace-write', justification: 'need token secret' })],
    ['control characters', 'workspace-write', 'low',
      escalationAction({ target: 'workspace-write', content: 'a\u0007b' })],
    ['oversized action', 'workspace-write', 'medium',
      escalationAction({ target: 'workspace-write', content: 'x'.repeat(4200) })],
    ['sensitive full access', 'danger-full-access', 'low',
      escalationAction({ target: 'danger-full-access', file: '.env' })],
  ];
  for (const [label, target, risk, action] of cases) {
    const id = randomUUID();
    blocked(q,
      startMessage({ id, tool: 'write', target, action }),
      verdictMessage(id, { action, risk, decision: 'allow', tokens: 4 }),
      label);
  }

  const s = fixture(t, { approval: 'supervised' });
  const sid = randomUUID();
  const sensitive = JSON.stringify({ file_path: '.env', content: 'password=hunter2' });
  blocked(s,
    startMessage({ id: sid, tool: 'write' }),
    verdictMessage(sid, { action: sensitive, risk: 'low', decision: 'allow', tokens: 2 }),
    'supervised sensitive ordinary call');

  assert.deepEqual(s.cli(), []);
  assertNoLeak(q);
  assertNoLeak(s);
});

test('tiered rejects ordinary calls and malformed or non-escalating requests', t => {
  const q = fixture(t);
  for (const risk of ['low', 'medium']) {
    const id = randomUUID();
    blocked(q,
      startMessage({ id, tool: 'write' }),
      verdictMessage(id, { action: plainAction(), risk, decision: 'allow', tokens: 2 }),
      `ordinary tiered ${risk} allow`);
  }

  {
    const id = randomUUID();
    const action = escalationAction();
    blocked(q,
      { type: 'start', id, tool: 'write', action },
      verdictMessage(id, { action, risk: 'low', decision: 'allow', tokens: 2 }),
      'tiered start without target');
  }

  {
    const id = randomUUID();
    const action = escalationAction();
    blocked(q,
      { type: 'start', id, tool: 'write', target: 'workspace-write' },
      verdictMessage(id, { action, risk: 'low', decision: 'allow', tokens: 2 }),
      'tiered start without action');
  }

  {
    const id = randomUUID();
    const action = JSON.stringify({ file_path: FILE, content: 'ok', justification: JUSTIFY });
    blocked(q,
      startMessage({ id, tool: 'write', target: 'workspace-write', action }),
      verdictMessage(id, { action, risk: 'low', decision: 'allow', tokens: 2 }),
      'action without sandbox_permissions');
  }

  {
    const id = randomUUID();
    const action = escalationAction({ target: 'danger-full-access' });
    blocked(q,
      startMessage({ id, tool: 'write', target: 'workspace-write', action }),
      verdictMessage(id, { action, risk: 'low', decision: 'allow', tokens: 2 }),
      'target and action mismatch');
  }

  for (const [label, justification] of [
    ['missing justification', undefined],
    ['empty justification', ''],
    ['blank justification', '   '],
    ['non-string justification', 42],
  ]) {
    const id = randomUUID();
    const args = { file_path: FILE, content: 'ok', sandbox_permissions: 'workspace-write' };
    if (justification !== undefined) args.justification = justification;
    const action = JSON.stringify(args);
    blocked(q,
      startMessage({ id, tool: 'write', target: 'workspace-write', action }),
      verdictMessage(id, { action, risk: 'low', decision: 'allow', tokens: 2 }),
      label);
  }

  {
    const id = randomUUID();
    const action = JSON.stringify({
      file_path: FILE, content: 'ok', sandbox_permissions: 'full', justification: JUSTIFY,
    });
    blocked(q,
      startMessage({ id, tool: 'write', target: 'full', action }),
      verdictMessage(id, { action, risk: 'low', decision: 'allow', tokens: 2 }),
      'unknown target');
  }

  {
    const id = randomUUID();
    const action = escalationAction({ target: 'read-only' });
    blocked(q,
      startMessage({ id, tool: 'write', target: 'read-only', action }),
      verdictMessage(id, { action, risk: 'low', decision: 'allow', tokens: 2 }),
      'read-only target from read-only');
  }

  blocked(q,
    { type: 'start', id: 'not-a-uuid', tool: 'write', target: 'workspace-write', action: escalationAction() },
    undefined,
    'invalid approval identifier');

  const writable = fixture(t, { permission: 'workspace-write' });
  for (const [label, target] of [['same permission', 'workspace-write'], ['downgrade', 'read-only']]) {
    const id = randomUUID();
    const action = escalationAction({ target });
    blocked(writable,
      startMessage({ id, tool: 'write', target, action }),
      verdictMessage(id, { action, risk: 'low', decision: 'allow', tokens: 2 }),
      `workspace-write -> ${label}`);
  }

  assert.deepEqual(q.cli(), []);
  assert.deepEqual(writable.cli(), []);
});

test('duplicate starts, replayed verdicts and tampered actions are rejected', t => {
  const q = fixture(t);

  {
    const id = randomUUID();
    blocked(q,
      startMessage({ id, tool: 'write', target: 'workspace-write', action: escalationAction() }),
      verdictMessage(id, {
        action: escalationAction({ content: 'changed' }),
        risk: 'low', decision: 'allow', tokens: 2,
      }),
      'changed verdict action');
  }

  {
    const id = randomUUID();
    const action = escalationAction({ target: 'workspace-write' });
    blocked(q,
      startMessage({ id, tool: 'write', target: 'danger-full-access', action }),
      verdictMessage(id, { action, risk: 'low', decision: 'allow', tokens: 2 }),
      'full access target with write action');
  }

  {
    const id = randomUUID();
    const action = `{"file_path":"${FILE}","content":"ok","sandbox_permissions":"danger-full-access",`
      + `"justification":"${JUSTIFY}","sandbox_permissions":"workspace-write"}`;
    blocked(q,
      startMessage({ id, tool: 'write', target: 'workspace-write', action }),
      verdictMessage(id, { action, risk: 'low', decision: 'allow', tokens: 2 }),
      'duplicate JSON keys');
  }

  const beforePending = q.sent.length;
  const req = escalate(q, { risk: 'medium', decision: 'deny' });
  assert.equal(q.sent.length, beforePending);
  pendingOf(q, req.id);
  const dupStart = q.raw(startMessage({
    id: req.id, tool: 'write', target: 'workspace-write',
    action: escalationAction({ content: 'replacement' }),
  }));
  q.poll();
  assert.equal(q.sent.slice(beforePending).some(message => message.allow), false);
  let live = q.cli();
  if (dupStart.thrown) {
    assert.equal(live.length, 1);
    assert.equal(live[0].id, req.id);
    assert.equal(live[0].stage, 'lead');
    assert.equal(live[0].action, req.action);
  } else {
    assert.ok(live.length <= 1);
    if (live.length) {
      assert.equal(live[0].id, req.id);
      assert.equal(live[0].action, req.action);
    }
  }
  if (live.length) {
    q.cli(req.id, 'deny');
    q.poll();
    assert.equal(q.sent.at(-1).id, req.id);
    assert.equal(q.sent.at(-1).allow, false);
  }
  assert.deepEqual(q.cli(), []);

  const auto = escalate(q, { risk: 'low', decision: 'allow' });
  assert.equal(q.sent.at(-1).id, auto.id);
  assert.equal(q.sent.at(-1).allow, true);
  const beforeReplay = q.sent.length;
  const replay = q.raw(verdictMessage(auto.id, {
    action: auto.action, risk: 'low', decision: 'allow', tokens: 5,
  }));
  q.poll();
  const replayed = q.sent.slice(beforeReplay);
  assert.equal(replayed.some(message => message.allow), false);
  assert.equal(q.cli().length, 0);
  assert.ok(replay.thrown || replayed.every(message => message.allow === false));

  const leadReq = escalate(q, { risk: 'medium', decision: 'deny' });
  const beforeLeadReplay = q.sent.length;
  pendingOf(q, leadReq.id);
  const second = q.raw(verdictMessage(leadReq.id, {
    action: leadReq.action, risk: 'low', decision: 'allow', tokens: 5,
  }));
  q.poll();
  assert.equal(q.sent.slice(beforeLeadReplay).some(message => message.allow), false);
  live = q.cli();
  if (second.thrown) {
    assert.equal(live.length, 1);
    assert.equal(live[0].id, leadReq.id);
    assert.equal(live[0].stage, 'lead');
  } else {
    assert.ok(live.length <= 1);
    if (live.length) assert.equal(live[0].id, leadReq.id);
  }
  if (live.length) {
    q.cli(leadReq.id, 'deny');
    q.poll();
    assert.equal(q.sent.at(-1).id, leadReq.id);
    assert.equal(q.sent.at(-1).allow, false);
  }
  assert.deepEqual(q.cli(), []);

  const tampered = escalate(q, { risk: 'medium', decision: 'deny' });
  pendingOf(q, tampered.id);
  q.cli(tampered.id, 'allow');
  writeFileSync(join(q.dir, 'pending-' + tampered.id + '.json'), '{}');
  q.poll();
  assert.equal(q.sent.at(-1).id, tampered.id);
  assert.equal(q.sent.at(-1).allow, false);
  assert.notEqual(q.job.approvals.find(item => item.id === tampered.id).outcome, 'allowed');
  assert.deepEqual(q.cli(), []);
  assert.throws(() => q.cli(tampered.id, 'allow'));
  assert.deepEqual(readdirSync(q.dir), [HISTORY]);
  assertNoLeak(q);
});

test('pending escalations expire, withdraw and cancel without granting permission', t => {
  {
    const q = fixture(t);
    const req = escalate(q, { risk: 'medium', decision: 'deny' });
    pendingOf(q, req.id);
    q.expire();
    q.poll();
    assert.equal(q.sent.at(-1).id, req.id);
    assert.equal(q.sent.at(-1).allow, false);
    assert.equal(q.job.approvals.find(item => item.id === req.id).outcome, 'expired');
    assert.deepEqual(q.cli(), []);
    assert.throws(() => q.cli(req.id, 'allow'));
  }

  {
    const q = fixture(t);
    const req = escalate(q, { risk: 'medium', decision: 'deny' });
    pendingOf(q, req.id);
    q.cli(req.id, 'escalate');
    q.poll();
    assert.equal(pendingOf(q, req.id).stage, 'user');
    q.expire();
    q.poll();
    assert.equal(q.sent.at(-1).id, req.id);
    assert.equal(q.sent.at(-1).allow, false);
    assert.equal(q.job.approvals.find(item => item.id === req.id).outcome, 'expired');
    assert.deepEqual(q.cli(), []);
    assert.throws(() => q.cli(req.id, 'user-allow'));
  }

  {
    const q = fixture(t);
    const req = escalate(q, { risk: 'medium', decision: 'deny' });
    pendingOf(q, req.id);
    q.message({ type: 'withdraw', id: req.id });
    assert.equal(q.job.approvals.find(item => item.id === req.id).outcome, 'cancelled');
    assert.equal(q.sent.some(message => message.allow), false);
    assert.deepEqual(q.cli(), []);
    assert.throws(() => q.cli(req.id, 'allow'));
  }

  {
    const q = fixture(t);
    const req = escalate(q, { risk: 'medium', decision: 'deny' });
    pendingOf(q, req.id);
    q.cli(req.id, 'allow');
    q.cancel();
    q.poll();
    q.end();
    assert.equal(q.sent.some(message => message.allow), false);
    assert.equal(q.job.approvals.find(item => item.id === req.id).outcome, 'cancelled');
    assert.deepEqual(q.cli(), []);
    assert.deepEqual(readdirSync(q.dir), [HISTORY]);
  }
});

test('unrecognized tools and IDs replayed after the 80-entry display window cannot be granted',t=>{
  const q=fixture(t);
  const action=escalationAction();
  const fake=startMessage({tool:'read',target:'workspace-write',action});
  blocked(q,fake,verdictMessage(fake.id,{action}),'unexpected escalation tool');
  for(let i=0;i<80;i++)escalate(q);
  assert.equal(q.job.approvals.some(row=>row.id===fake.id),false);
  assert.throws(()=>q.message({...fake,tool:'write'}),/Invalid approval start/);
});


test('graded automatically allows only verified ordinary or workspace calls, never full access', t => {
  const q=fixture(t,{approval:'graded'});
  for(const risk of ['low','medium']){
    const id=randomUUID(), action=plainAction();
    q.message(startMessage({id,tool:'read',action}));
    q.message(verdictMessage(id,{risk,action}));
    assert.deepEqual(q.sent.at(-1),{id,type:'decision',allow:true});
    const workspace=escalate(q,{risk});
    assert.equal(q.sent.at(-1).id,workspace.id);
    assert.equal(q.sent.at(-1).allow,true);
    const full=escalate(q,{risk,target:'danger-full-access'});
    nativePending(pendingOf(q,full.id),{...full,risk});
    q.cli(full.id,'deny');
    q.poll();
    assert.equal(q.sent.at(-1).allow,false);
  }
  assertNoLeak(q);
});

test('graded sends medium denials to the lead for both kinds of calls', t => {
  const q=fixture(t,{approval:'graded'});
  const risk='medium';
  const id=randomUUID(), action=plainAction();
  q.message(startMessage({id,tool:'read',action}));
  q.message(verdictMessage(id,{risk,action,decision:'deny'}));
  assert.equal(pendingOf(q,id).risk,risk);
  q.cli(id,'deny');
  q.poll();
  const request=escalate(q,{risk,decision:'deny',target:'danger-full-access'});
  nativePending(pendingOf(q,request.id),{...request,risk});
  q.cli(request.id,'escalate');
  q.poll();
  assert.equal(pendingOf(q,request.id).stage,'user');
  q.cli(request.id,'user-deny');
  q.poll();
  assert.ok(q.sent.every(m=>!m.allow));
  assertNoLeak(q);
});

test('graded blocks high risk before manual review for ordinary tools and both escalation targets', t => {
  const q=fixture(t,{approval:'graded'});
  for(const target of [undefined,'workspace-write','danger-full-access']){
    const action=target?escalationAction({target}):plainAction();
    const start=startMessage({target,action});
    const {id}=start;
    q.message(start);
    q.message(verdictMessage(id,{action,risk:'high',decision:'deny',hard:false}));
    assert.deepEqual(q.sent.at(-1),{type:'decision',id,allow:false});
    assert.deepEqual(q.cli(),[]);
    for(const verb of ['allow','escalate','user-allow'])
      assert.throws(()=>q.cli(id,verb),/No matching live approval/);
    const log=readFileSync(join(q.dir,HISTORY),'utf8').trim().split('\n').map(line=>JSON.parse(line)).filter(r=>r.id===id);
    assert.deepEqual(log.map(r=>r.event),['start','auto_deny']);
    assert.equal(log[1].by,'auto');
    assert.equal(log[1].risk,'high');
    assert.equal(log[1].target,target);
    assert.equal(log[1].outcome,'rejected');
  }
  assert.deepEqual(readdirSync(q.dir),[HISTORY]);
  assertNoLeak(q);
});

test('graded refuses changed arguments, invalid risk pairs, technical failures and hard blocks', t => {
  const q=fixture(t,{approval:'graded'});
  for(const change of [{action:plainAction('changed.txt')},{risk:'high',decision:'allow'},
    {risk:'low',decision:'deny'},{risk:'error'},{risk:'high',decision:'deny',hard:true},
    {action:escalationAction()},{decision:'unknown'}]){
    const id=randomUUID(), action=plainAction();
    blocked(q,startMessage({id,action}),verdictMessage(id,{action,...change}),JSON.stringify(change));
  }
  assertNoLeak(q);
});

test('v3 tiered auto-allows an explicitly approved one-shot full access without a lead event',t=>{
  for(const permission of ['read-only','workspace-write'])for(const risk of ['low','medium']){
    const q=fixture(t,{approvalVersion:3,permission});
    const {id}=escalate(q,{target:'danger-full-access',risk});
    assert.deepEqual(q.sent,[{type:'decision',id,allow:true}]);
    assert.deepEqual(q.cli(),[]);
    assert.equal(q.job.approvals[0].by,'auto');
    assert.equal(q.job.approvals[0].outcome,'allowed');
    assert.ok(q.raw(verdictMessage(id)).thrown);
  }
});
test('v3 tiered retains denials, hard stops, parameter binding and escalation for medium deny',t=>{
  const target='danger-full-access';
  for(const spec of [{risk:'high',decision:'deny'},{hard:true},{risk:'invalid'},{verdict:{action:escalationAction({target,content:'changed'})}}]){
    const q=fixture(t,{approvalVersion:3});
    escalate(q,{target,...spec});
    assert.equal(q.sent[0].allow,false);
    assert.deepEqual(q.cli(),[]);
  }
  const q=fixture(t,{approvalVersion:3});
  const {id}=escalate(q,{target,risk:'medium',decision:'deny'});
  assert.equal(q.cli()[0].stage,'lead');
  q.expire(123);
  q.cli(id,'deny');
  q.poll();
  assert.equal(q.job.approvalWaitMs,123);
  assert.equal(q.sent[0].allow,false);
});
