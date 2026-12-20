import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, mkdirSync, rmSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import {
  MAX_APPROVALS,
  sanitizeApprovals,
  approvalHistory,
  waitingStages,
  approvalSummary,
  approvalStatus,
  approvalModeLabel,
  approvalModeTitle,
  isApprovalMode,
  APPROVAL_MODE_LABELS,
  approvalNativePolicy,
  approvalNativeLabel,
  approvalNativeTitle,
  approvalModelReview,
  approvalModelReviewLabel,
  approvalPermissionLabel,
  approvalPermissionTitle,
  isApprovalPermission,
  approvalBadges,
  APPROVAL_PERMISSION_LABELS,
  APPROVAL_NATIVE_LABELS,
  APPROVAL_REVIEW_LABELS,
} from '../web/approvals.mjs';

const uuid = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const at = '2025-02-03T04:05:06.000Z';
const entry = (overrides = {}) => ({
  id: uuid(1),
  tool: 'pwsh',
  stage: 'lead',
  outcome: 'pending',
  by: 'auto',
  at,
  updated: '2025-02-03T04:05:07.000Z',
  ...overrides,
});

test('sanitizeApprovals copies only whitelisted public fields and drops approval IDs and details', () => {
  const raw = [entry({
    command: 'rm -rf /secret-command',
    args: ['--token=SECRET_ARGS'],
    reason: 'PRIVATE_REASON',
    path: 'C:\\Users\\Alice\\private.txt',
    extra: 'UNKNOWN_EXTRA',
  })];
  const snapshot = JSON.stringify(raw);
  const safe = sanitizeApprovals(raw);
  assert.equal(safe.length, 1);
  assert.deepEqual(safe[0], {
    tool: 'pwsh',
    stage: 'lead',
    outcome: 'pending',
    by: 'auto',
    at,
    updated: '2025-02-03T04:05:07.000Z',
  });
  assert.deepEqual(Object.keys(safe[0]).sort(), ['at', 'by', 'outcome', 'stage', 'tool', 'updated']);
  const serialized = JSON.stringify(safe);
  for (const hidden of [uuid(1), 'secret-command', 'SECRET_ARGS', 'PRIVATE_REASON', 'Alice', 'private.txt', 'UNKNOWN_EXTRA']) {
    assert(!serialized.includes(hidden), hidden);
  }
  assert.equal(JSON.stringify(raw), snapshot);
  assert.deepEqual(sanitizeApprovals(undefined), []);
  assert.deepEqual(sanitizeApprovals(null), []);
  assert.deepEqual(sanitizeApprovals('not-an-array'), []);
  assert.deepEqual(sanitizeApprovals({0: entry()}), []);
});

test('sanitizeApprovals enforces strict field types, enums and ISO timestamps', () => {
  assert.equal(sanitizeApprovals([entry({id: uuid(9).toUpperCase(), tool: 'mcp_server.tool-1'})]).length, 1);
  assert.equal(sanitizeApprovals([entry({at: '2025-02-03T04:05:06Z', updated: '2025-02-03T12:05:07+08:00'})]).length, 1);

  const invalid = [
    null,
    undefined,
    'approval',
    42,
    [],
    entry({id: undefined}),
    entry({id: 'not-a-uuid'}),
    entry({id: '123e4567-e89b-12d3-a456-42661417400'}),
    entry({id: '../approval-id'}),
    entry({id: uuid(1) + '<script>'}),
    entry({tool: undefined}),
    entry({tool: ''}),
    entry({tool: 'pwsh --secret'}),
    entry({tool: '../pwsh'}),
    entry({tool: 'C:\\tool'}),
    entry({tool: '工具'}),
    entry({tool: 'a'.repeat(65)}),
    entry({tool: 12}),
    entry({stage: 'agent'}),
    entry({stage: 'LEAD'}),
    entry({outcome: 'approved'}),
    entry({outcome: ''}),
    entry({by: 'admin'}),
    entry({by: 'system '}),
    entry({at: 'yesterday'}),
    entry({at: '2025-02-03'}),
    entry({at: '2025-02-03T04:05:06.000Z '}),
    entry({at: '2025-13-03T04:05:06.000Z'}),
    entry({updated: '2025-02-30T04:05:06.000Z'}),
    entry({updated: '2025-02-03T04:05:06.000+08'}),
    entry({updated: 1738555506000}),
    entry({updated: undefined}),
    entry({command: 'ignored'}),
  ];
  for (const item of invalid.slice(0, 4)) {
    assert.deepEqual(sanitizeApprovals([item]), [], JSON.stringify(item));
  }
  // entry({command}) is the only case that is actually valid: extra fields are stripped, not exposed.
  const validExtra = invalid.at(-1);
  assert.deepEqual(Object.keys(sanitizeApprovals([validExtra])[0]).sort(),
    ['at', 'by', 'outcome', 'stage', 'tool', 'updated']);
  for (const item of invalid.slice(4, -1)) {
    assert.deepEqual(sanitizeApprovals([item]), [], JSON.stringify(item));
  }

  const mixed = sanitizeApprovals([
    invalid[5],
    entry({id: uuid(2), tool: 'read'}),
    invalid[12],
    entry({id: uuid(3), tool: 'apply_patch', stage: 'closed', outcome: 'allowed', by: 'lead'}),
  ]);
  assert.deepEqual(mixed.map(item => item.tool), ['read', 'apply_patch']);

  for (const stage of ['auto', 'lead', 'user', 'closed']) {
    for (const outcome of ['pending', 'allowed', 'rejected', 'cancelled', 'expired', 'error']) {
      assert.equal(sanitizeApprovals([entry({stage, outcome})]).length, 1);
    }
  }
});

test('sanitizeApprovals keeps at most the last 80 valid records in order', () => {
  assert.equal(MAX_APPROVALS, 80);
  const raw = Array.from({length: 85}, (_, index) => entry({
    id: uuid(index + 1),
    tool: 'tool_' + index,
    stage: 'auto',
    outcome: 'allowed',
    by: 'auto',
  }));
  const safe = sanitizeApprovals(raw);
  assert.equal(safe.length, 80);
  assert.equal(safe[0].tool, 'tool_5');
  assert.equal(safe.at(-1).tool, 'tool_84');
  assert.deepEqual(safe.map(item => item.tool), raw.slice(-80).map(item => item.tool));

  const withInvalidTail = sanitizeApprovals([
    ...raw.slice(0, 79),
    entry({id: uuid(100), tool: 'invalid tool'}),
  ]);
  assert.equal(withInvalidTail.length, 79);
  assert.equal(withInvalidTail.at(-1).tool, 'tool_78');
});

test('waitingStages, approvalSummary and approvalStatus derive read-only display state', () => {
  const records = [
    entry({id: uuid(1), stage: 'lead', outcome: 'pending', by: 'auto'}),
    entry({id: uuid(2), stage: 'user', outcome: 'pending', by: 'lead'}),
    entry({id: uuid(3), stage: 'auto', outcome: 'pending', by: 'auto'}),
    entry({id: uuid(4), stage: 'closed', outcome: 'pending', by: 'system'}),
    entry({id: uuid(5), stage: 'closed', outcome: 'allowed', by: 'lead'}),
    entry({id: uuid(6), stage: 'closed', outcome: 'rejected', by: 'user'}),
    entry({id: uuid(7), stage: 'closed', outcome: 'expired', by: 'system'}),
    entry({id: uuid(8), stage: 'closed', outcome: 'error', by: 'system'}),
  ];
  assert.deepEqual(waitingStages(records), ['lead', 'user']);
  assert.deepEqual(waitingStages(records.slice(2)), []);
  assert.deepEqual(waitingStages(records.slice(0, 1)), ['lead']);
  assert.deepEqual(waitingStages(null), []);

  const summary = approvalSummary(records);
  assert.equal(summary.total, 8);
  assert.deepEqual(summary.by, {auto: 2, lead: 2, user: 1, system: 3});
  assert.deepEqual(summary.waiting, {lead: 1, user: 1});
  assert.deepEqual(approvalSummary(null), {
    total: 0,
    by: {auto: 0, lead: 0, user: 0, system: 0},
    waiting: {lead: 0, user: 0},
  });

  assert.equal(approvalStatus(entry({stage: 'lead', outcome: 'pending'})), '等待主代理');
  assert.equal(approvalStatus(entry({stage: 'user', outcome: 'pending'})), '等待用户');
  assert.equal(approvalStatus(entry({stage: 'auto', outcome: 'pending'})), '自动处理中');
  assert.equal(approvalStatus(entry({stage: 'closed', outcome: 'pending'})), '等待中');
  assert.equal(approvalStatus(entry({outcome: 'allowed'})), '已允许');
  assert.equal(approvalStatus(entry({outcome: 'rejected'})), '已拒绝');
  assert.equal(approvalStatus(entry({outcome: 'cancelled'})), '已取消');
  assert.equal(approvalStatus(entry({outcome: 'expired'})), '已过期');
  assert.equal(approvalStatus(entry({outcome: 'error'})), '出错');
  assert.equal(approvalStatus(entry({outcome: 'toString'})), '未知');
  assert.equal(approvalStatus(null), '未知');
});

test('approvalModeLabel and approvalModeTitle map known modes and never guess missing ones', () => {
  assert.deepEqual(APPROVAL_MODE_LABELS, {
    sandbox: '仅审提权',
    tiered: '分级审批',
    supervised: '逐次确认',
    strict: '仅沙箱',
  });
  for (const [mode, label] of Object.entries({
    sandbox: '仅审提权',
    tiered: '分级审批',
    supervised: '逐次确认',
    strict: '仅沙箱',
  })) {
    assert.equal(isApprovalMode(mode), true);
    assert.equal(approvalModeLabel(mode), label);
    assert.match(approvalModeTitle(mode), new RegExp(mode));
  }
  assert.match(approvalModeTitle('sandbox'), /无模型审查/);
  assert.match(approvalModeTitle('sandbox'), /原生申请额外权限/);
  assert.match(approvalModeTitle('sandbox'), /必要时转用户/);
  assert.match(approvalModeTitle('strict'), /无模型审查/);
  assert.match(approvalModeTitle('strict'), /不转交/);
  assert.match(approvalModeTitle('tiered'), /模型分级审查/);
  assert.match(approvalModeTitle('tiered'), /主代理复核/);
  assert.match(approvalModeTitle('supervised'), /模型审查/);
  assert.match(approvalModeTitle('supervised'), /逐次确认/);
  for (const mode of [undefined, null, '', 'full', 'TIERED', 'strict ', 'toString', '__proto__', 0, true, {}, '<script>']) {
    assert.equal(isApprovalMode(mode), false, String(mode));
    assert.equal(approvalModeLabel(mode), '审批模式未记录', String(mode));
    assert.equal(approvalModeTitle(mode), '本轮审批模式未记录，不推断原生策略或模型审查', String(mode));
  }
});

test('approval modes expose native ask/never and the model review switch without guessing', () => {
  assert.deepEqual(APPROVAL_NATIVE_LABELS, {ask: '提权需申请', never: '禁止提权'});
  assert.deepEqual(APPROVAL_REVIEW_LABELS, {on: '模型审查：开', off: '模型审查：关'});
  const expected = {
    sandbox: {native: 'ask', review: false},
    strict: {native: 'never', review: false},
    tiered: {native: 'never', review: true},
    supervised: {native: 'never', review: true},
  };
  for (const [mode, want] of Object.entries(expected)) {
    assert.equal(approvalNativePolicy(mode), want.native, mode);
    assert.equal(approvalNativeLabel(mode), want.native==='ask'?'提权需申请':'禁止提权', mode);
    assert.match(approvalNativeTitle(mode), new RegExp(want.native), mode);
    assert.equal(approvalModelReview(mode), want.review, mode);
    assert.equal(approvalModelReviewLabel(mode), want.review ? '模型审查：开' : '模型审查：关', mode);
  }
  for (const mode of [undefined, null, '', 'full', 'TIERED', 'toString', '__proto__', 0, true, {}]) {
    assert.equal(approvalNativePolicy(mode), null, String(mode));
    assert.equal(approvalNativeLabel(mode), '原生策略未记录', String(mode));
    assert.equal(approvalNativeTitle(mode), 'DSH 原生 ask/never 未记录', String(mode));
    assert.equal(approvalModelReview(mode), null, String(mode));
    assert.equal(approvalModelReviewLabel(mode), '模型审查未记录', String(mode));
  }
});

test('approval permission labels map the two sandbox modes and never guess missing values', () => {
  assert.deepEqual(APPROVAL_PERMISSION_LABELS, {
    'read-only': '仅可查看',
    'workspace-write': '工作区内修改',
  });
  for (const [permission, label] of Object.entries(APPROVAL_PERMISSION_LABELS)) {
    assert.equal(isApprovalPermission(permission), true);
    assert.equal(approvalPermissionLabel(permission), label);
    assert.match(approvalPermissionTitle(permission), /受限沙箱/);
    assert.match(approvalPermissionTitle(permission), new RegExp(permission));
  }
  for (const permission of [undefined, null, '', 'read_only', 'full', 'READ-ONLY', 'read-only ',
    'toString', '__proto__', 0, true, {}, 'read-only;alert(1)', '<script>']) {
    assert.equal(isApprovalPermission(permission), false, String(permission));
    assert.equal(approvalPermissionLabel(permission), '权限未记录', String(permission));
    assert.equal(approvalPermissionTitle(permission), 'DSH 实际权限未记录', String(permission));
    if (typeof permission === 'string' && permission) {
      assert.equal(approvalPermissionLabel(permission).includes(permission), false, permission);
      assert.equal(approvalPermissionTitle(permission).includes(permission), false, permission);
    }
  }
});

test('approvalBadges renders two distinct compact badges with safe missing fallbacks', () => {
  assert.deepEqual(approvalBadges('sandbox', 'read-only'), {
    permission: {
      text: 'DSH · 仅可查看 · 提权需申请',
      title: 'DSH 实际权限：受限沙箱 · read-only（仅可查看） / DSH 原生 ask：仅在申请额外权限时交主代理审核，必要时转用户',
      mode: 'sandbox',
      permission: 'read-only',
      unknown: false,
    },
    policy: {
      text: '主代理审批 · 仅审提权 · 模型审查：关',
      title: '主代理审批策略 sandbox（仅审提权）无模型审查。DSH 原生申请额外权限时交主代理审核，必要时转用户',
      mode: 'sandbox',
      unknown: false,
    },
  });
  assert.equal(approvalBadges('strict', 'workspace-write').permission.text,
    'DSH · 工作区内修改 · 禁止提权');
  assert.equal(approvalBadges('strict', 'workspace-write').policy.text,
    '主代理审批 · 仅沙箱 · 模型审查：关');
  assert.equal(approvalBadges('tiered', 'workspace-write').permission.text,
    'DSH · 工作区内修改 · 禁止提权');
  assert.equal(approvalBadges('tiered', 'workspace-write').policy.text,
    '主代理审批 · 分级审批 · 模型审查：开');
  assert.equal(approvalBadges('supervised', 'read-only').permission.text,
    'DSH · 仅可查看 · 禁止提权');
  assert.equal(approvalBadges('supervised', 'read-only').policy.text,
    '主代理审批 · 逐次确认 · 模型审查：开');

  const missing = approvalBadges(undefined, undefined);
  assert.equal(missing.permission.text, 'DSH 权限未记录 · 原生策略未记录');
  assert.equal(missing.permission.title, 'DSH 实际权限未记录 / DSH 原生 ask/never 未记录');
  assert.equal(missing.permission.mode, 'unknown');
  assert.equal(missing.permission.permission, 'unknown');
  assert.equal(missing.permission.unknown, true);
  assert.equal(missing.policy.text, '主代理审批 · 审批模式未记录');
  assert.equal(missing.policy.title, '本轮审批模式未记录，不推断原生策略或模型审查');
  assert.equal(missing.policy.mode, 'unknown');
  assert.equal(missing.policy.unknown, true);

  const noPermission = approvalBadges('tiered', null);
  assert.equal(noPermission.permission.text, 'DSH 权限未记录 · 禁止提权');
  assert.equal(noPermission.permission.permission, 'unknown');
  assert.equal(noPermission.permission.unknown, true);
  assert.equal(noPermission.policy.text, '主代理审批 · 分级审批 · 模型审查：开');
  const noMode = approvalBadges('full', 'read-only');
  assert.equal(noMode.permission.text, 'DSH · 仅可查看 · 原生策略未记录');
  assert.equal(noMode.permission.mode, 'unknown');
  assert.equal(noMode.policy.text, '主代理审批 · 审批模式未记录');
  assert.equal(noMode.policy.unknown, true);

  const unsafe = JSON.stringify(approvalBadges('<img src=x onerror=alert(1)>', '<script>alert(1)</script>'));
  for (const value of ['<img', 'onerror', '<script', 'alert']) {
    assert.equal(unsafe.includes(value), false, value);
  }
});

test('approvalHistory accepts native_ask without fabricating risk and keeps follow-up events', () => {
  const nativeAt = '2025-02-03T04:05:07.000Z';
  const events = [
    entry({id: uuid(7), tool: 'pwsh', stage: 'lead', by: 'lead', outcome: 'pending',
      updated: nativeAt, event: 'native_ask',
      command: 'SECRET_NATIVE_COMMAND', args: ['SECRET_NATIVE_ARGS'], reason: 'SECRET_NATIVE_REASON'}),
    entry({id: uuid(7), tool: 'pwsh', stage: 'user', by: 'user', outcome: 'pending',
      updated: '2025-02-03T04:05:08.000Z', event: 'escalate'}),
    entry({id: uuid(7), tool: 'pwsh', stage: 'closed', by: 'user', outcome: 'allowed',
      updated: '2025-02-03T04:05:09.000Z', event: 'allow'}),
  ];
  const result = approvalHistory(events);
  assert.deepEqual(result, [{
    tool: 'pwsh',
    stage: 'closed',
    outcome: 'allowed',
    by: 'user',
    at,
    updated: '2025-02-03T04:05:09.000Z',
    steps: [
      {event: 'native_ask', by: 'lead', updated: nativeAt},
      {event: 'escalate', by: 'user', updated: '2025-02-03T04:05:08.000Z'},
      {event: 'allow', by: 'user', updated: '2025-02-03T04:05:09.000Z'},
    ],
  }]);
  assert.equal('risk' in result[0], false);
  for (const step of result[0].steps) assert.equal('risk' in step, false);
  const serialized = JSON.stringify(result);
  for (const secret of [uuid(7), 'SECRET_NATIVE_COMMAND', 'SECRET_NATIVE_ARGS', 'SECRET_NATIVE_REASON',
    'command', 'args', 'reason']) {
    assert(!serialized.includes(secret), secret);
  }

  const denied = approvalHistory([
    entry({id: uuid(8), tool: 'pwsh', stage: 'lead', by: 'lead', outcome: 'pending', event: 'native_ask'}),
    entry({id: uuid(8), tool: 'pwsh', stage: 'closed', by: 'lead', outcome: 'rejected', event: 'deny'}),
  ]);
  assert.deepEqual(denied[0].steps.map(step => step.event), ['native_ask', 'deny']);
  assert.equal('risk' in denied[0], false);
  assert.equal('risk' in denied[0].steps[0], false);

  const pending = approvalHistory([events[0]]);
  assert.deepEqual(pending, [{
    tool: 'pwsh', stage: 'lead', outcome: 'pending', by: 'lead', at, updated: nativeAt,
    steps: [{event: 'native_ask', by: 'lead', updated: nativeAt}],
  }]);
});

test('dashboard exposes sanitized approvals in detail/round views and only waiting state in list', async t => {
  const base = mkdtempSync(join(tmpdir(), 'approvals-'));
  process.env.DISPATCHER_HOME = base;
  const {createDashboard} = await import('../scripts/dashboard.mjs');
  const http = createDashboard();
  await new Promise(resolve => http.listen(0, '127.0.0.1', resolve));
  t.after(() => { http.close(); rmSync(base, {recursive: true, force: true}); });
  const url = 'http://127.0.0.1:' + http.address().port;
  const headers = {'x-dispatcher': 'local'};
  const get = path => fetch(url + path, {headers});
  const taskDir = name => {
    const dir = join(base, 'tasks', name);
    mkdirSync(dir, {recursive: true});
    return dir;
  };
  const writeTask = (name, data) => {
    const dir = taskDir(name);
    writeFileSync(join(dir, 'state.json'), JSON.stringify({
      id: name, status: 'reported', started: '2025-01-01T00:00:00.000Z', ...data,
    }));
    return dir;
  };

  const currentRecords = [
    entry({id: uuid(1), tool: 'lead_tool', stage: 'lead', outcome: 'pending', by: 'auto',
      command: 'SECRET_COMMAND_ONE', args: ['SECRET_ARGS_ONE'], reason: 'SECRET_REASON_ONE',
      path: 'C:\\Users\\Alice\\SECRET_PATH_ONE'}),
    entry({id: uuid(2), tool: 'user_tool', stage: 'user', outcome: 'pending', by: 'lead',
      command: 'SECRET_COMMAND_TWO'}),
    entry({id: uuid(3), tool: 'allowed_tool', stage: 'closed', outcome: 'allowed', by: 'lead'}),
    entry({id: uuid(4), tool: 'rejected_tool', stage: 'closed', outcome: 'rejected', by: 'user'}),
    entry({id: uuid(5), tool: 'bad tool with spaces', stage: 'closed', outcome: 'error', by: 'system'}),
    entry({id: 'not-a-uuid', tool: 'bad_id_tool', stage: 'closed', outcome: 'error', by: 'system'}),
    entry({id: uuid(6), tool: 'auto_tool', stage: 'auto', outcome: 'pending', by: 'auto'}),
    null,
  ];
  const approvalDir = writeTask('approval-task', {approvals: currentRecords});
  writeFileSync(join(approvalDir, 'round-1.json'), JSON.stringify({
    id: 'approval-task', status: 'reported', started: '2025-01-01T00:00:00.000Z',
    approvals: [entry({id: uuid(20), tool: 'round_tool', stage: 'user', outcome: 'pending', by: 'auto',
      command: 'ROUND_SECRET'})],
  }));
  writeFileSync(join(approvalDir, 'round-2.json'), JSON.stringify({
    id: 'approval-task', status: 'reported', started: '2025-01-01T00:00:00.000Z',
  }));

  writeTask('legacy-task', {});
  writeTask('closed-task', {approvals: [
    entry({id: uuid(30), tool: 'closed_tool', stage: 'closed', outcome: 'rejected', by: 'user'}),
  ]});
  writeTask('empty-task', {approvals: []});
  writeTask('broken-task', {approvals: {id: uuid(40), tool: 'broken_tool'}});
  writeTask('cap-task', {approvals: Array.from({length: 90}, (_, index) => entry({
    id: uuid(100 + index),
    tool: 'cap_' + index,
    stage: 'closed',
    outcome: 'allowed',
    by: 'auto',
  }))});

  assert.match((await fetch(url + '/approvals.mjs')).headers.get('content-type'), /javascript/);

  const detail = await (await get('/api/tasks/approval-task')).json();
  assert.deepEqual(detail.approvals, [
    {tool: 'lead_tool', stage: 'lead', outcome: 'pending', by: 'auto', at, updated: '2025-02-03T04:05:07.000Z'},
    {tool: 'user_tool', stage: 'user', outcome: 'pending', by: 'lead', at, updated: '2025-02-03T04:05:07.000Z'},
    {tool: 'allowed_tool', stage: 'closed', outcome: 'allowed', by: 'lead', at, updated: '2025-02-03T04:05:07.000Z'},
    {tool: 'rejected_tool', stage: 'closed', outcome: 'rejected', by: 'user', at, updated: '2025-02-03T04:05:07.000Z'},
    {tool: 'auto_tool', stage: 'auto', outcome: 'pending', by: 'auto', at, updated: '2025-02-03T04:05:07.000Z'},
  ]);
  for (const record of detail.approvals) {
    assert.deepEqual(Object.keys(record).sort(), ['at', 'by', 'outcome', 'stage', 'tool', 'updated']);
  }
  const detailText = await (await get('/api/tasks/approval-task')).text();
  for (const secret of [
    uuid(1), uuid(2), uuid(3), 'SECRET_COMMAND_ONE', 'SECRET_COMMAND_TWO', 'SECRET_ARGS_ONE',
    'SECRET_REASON_ONE', 'Alice', 'SECRET_PATH_ONE', 'bad tool with spaces', 'bad_id_tool',
  ]) assert(!detailText.includes(secret), secret);

  const roundOne = await (await get('/api/tasks/approval-task/1')).json();
  assert.deepEqual(roundOne.approvals, [
    {tool: 'round_tool', stage: 'user', outcome: 'pending', by: 'auto', at, updated: '2025-02-03T04:05:07.000Z'},
  ]);
  assert(!JSON.stringify(roundOne).includes('ROUND_SECRET'));
  const roundTwo = await (await get('/api/tasks/approval-task/2')).json();
  assert.equal('approvals' in roundTwo, false);
  assert.equal('approvalWaiting' in roundTwo, false);

  const legacy = await (await get('/api/tasks/legacy-task')).json();
  assert.equal('approvals' in legacy, false);
  const empty = await (await get('/api/tasks/empty-task')).json();
  assert.deepEqual(empty.approvals, []);
  const broken = await (await get('/api/tasks/broken-task')).json();
  assert.equal('approvals' in broken, false);

  const capped = await (await get('/api/tasks/cap-task')).json();
  assert.equal(capped.approvals.length, MAX_APPROVALS);
  assert.equal(capped.approvals[0].tool, 'cap_10');
  assert.equal(capped.approvals.at(-1).tool, 'cap_89');

  const list = await (await get('/api/tasks')).json();
  const byId = Object.fromEntries(list.map(row => [row.id, row]));
  assert.deepEqual(byId['approval-task'].approvalWaiting, ['lead', 'user']);
  assert.equal('approvals' in byId['approval-task'], false);
  assert.equal('approvalWaiting' in byId['legacy-task'], false);
  assert.equal('approvalWaiting' in byId['closed-task'], false);
  assert.equal('approvalWaiting' in byId['empty-task'], false);
  assert.equal('approvalWaiting' in byId['broken-task'], false);
  assert.equal('approvalWaiting' in byId['cap-task'], false);
  const listText = await (await get('/api/tasks')).text();
  for (const secret of [
    uuid(1), 'lead_tool', 'user_tool', 'SECRET_COMMAND_ONE', 'SECRET_REASON_ONE',
    'Alice', 'SECRET_PATH_ONE', 'ROUND_SECRET', 'ROUND_TOOL', 'round_tool',
  ]) assert(!listText.includes(secret), secret);

  // No approval mutation endpoint is added by the read-only panel.
  assert.equal((await fetch(url + '/api/tasks/approval-task', {method: 'POST', headers})).status, 405);
  assert.equal((await get('/api/tasks/approval-task/approvals')).status, 404);
  assert.equal((await fetch(url + '/api/tasks/approval-task/approve', {method: 'POST', headers})).status, 404);
});

test('panel wires approvals into dialogue and list without write actions', () => {
  const panel = readFileSync(new URL('../web/panel.js', import.meta.url), 'utf8');
  const css = readFileSync(new URL('../web/style.css', import.meta.url), 'utf8');
  const dashboard = readFileSync(new URL('../scripts/dashboard.mjs', import.meta.url), 'utf8');
  assert.match(panel, /from '\.\/approvals\.mjs'/);
  assert.match(panel, /approvalCard/);
  assert.match(panel, /approvals/);
  assert.match(panel, /approval-wait/);
  assert.match(panel, /approvalWaiting/);
  assert.match(css, /\.approvals\b/);
  assert.match(css, /\.approvalRow\b/);
  assert.match(css, /\.approval-wait\b/);
  assert.match(dashboard, /'approvals\.mjs'/);
  assert.match(dashboard, /sanitizeApprovals/);
  assert(!/approve/i.test(panel));
});

test('panel shows DSH permission and lead approval policy as two compact badges beside the detail title', () => {
  const panel = readFileSync(new URL('../web/panel.js', import.meta.url), 'utf8');
  const css = readFileSync(new URL('../web/style.css', import.meta.url), 'utf8');
  const html = readFileSync(new URL('../web/index.html', import.meta.url), 'utf8');
  assert.match(panel, /approvalModeLabel/);
  assert.match(panel, /approvalModeTitle/);
  assert.match(panel, /approvalBadges/);
  assert.match(panel, /approval-mode dsh-mode/);
  assert.match(panel, /approval-mode policy-mode/);
  assert.match(panel, /\$\('name'\)\.after\(dshModeBadge,\s*policyModeBadge\)/);
  assert.match(panel, /showApprovalMode\(j\.approval,\s*j\.permission\)/);
  assert.match(panel, /approvalBadges\(mode,permission\)/);
  assert.match(panel, /node\.textContent=data\.text/);
  assert.match(panel, /node\.title=data\.title/);
  assert.doesNotMatch(panel, /permission==='read-only'/);
  assert.match(css, /\.approval-mode\b/);
  assert.match(css, /\.approval-mode\.dsh-mode\b/);
  assert.match(css, /\.approval-mode\.policy-mode\b/);
  assert.match(css, /\.title \.approval-mode\{[^}]*max-width:100%;white-space:normal/);
  assert.doesNotMatch(css, /\.reading[^{]*\.approval-mode[^{]*\{[^}]*display\s*:\s*none/);
  // HTML stays untouched; the badge is created with safe DOM helpers.
  assert.doesNotMatch(html, /approval-mode/);
  assert.doesNotMatch(panel, /innerHTML|insertAdjacentHTML|outerHTML/);
});

test('panel labels native_ask as a native permission request rather than model review', () => {
  const panel = readFileSync(new URL('../web/panel.js', import.meta.url), 'utf8');
  const block = panel.match(/const historyLabels=\{([\s\S]*?)\};/);
  assert.ok(block, 'historyLabels block');
  const native = block[1].match(/native_ask:'([^']+)'/);
  assert.ok(native, 'native_ask label');
  assert.match(native[1], /原生/);
  assert.match(native[1], /主代理/);
  assert.doesNotMatch(native[1], /模型|AI|审查/i);
  assert.match(panel, /historyLabels\[step\.event\]/);
  assert.match(panel, /批准本次调用/);
  assert.match(panel, /拒绝本次调用/);
  assert.match(panel, /historySteps\(r,\s*mode\)/);
  assert.match(panel, /step\.event==='start'.*native_ask/);
});
