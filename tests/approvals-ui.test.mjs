import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, mkdirSync, rmSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import {
  visibleApprovals,
  MAX_APPROVALS,
  APPROVAL_VERSION,
  sanitizeApprovals,
  approvalHistory,
  waitingStages,
  approvalSummary,
  approvalStatus,
  approvalModeLabel,
  approvalModeTitle,
  isApprovalMode,
  isLegacyApproval,
  APPROVAL_MODE_LABELS,
  approvalNativePolicy,
  approvalNativeLabel,
  approvalNativeTitle,
  approvalReviewScope,
  approvalModelReview,
  approvalModelReviewLabel,
  approvalReviewTitle,
  approvalPermissionLabel,
  approvalPermissionTitle,
  isApprovalPermission,
  approvalBadges,
  APPROVAL_PERMISSION_LABELS,
  APPROVAL_NATIVE_LABELS,
  APPROVAL_REVIEW_LABELS,
} from '../skills/dsh-dispatcher/web/approvals.mjs';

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

test('sanitizeApprovals preserves target and risk together and drops invalid values independently', () => {
  const safe = sanitizeApprovals([
    entry({id: uuid(1), target: 'danger-full-access', risk: 'medium'}),
    entry({id: uuid(2), target: 'arbitrary', risk: 'high'}),
    entry({id: uuid(3), target: 'workspace-write', risk: 'extreme'}),
    entry({id: uuid(4), target: 'workspace-write', risk: 'low'}),
  ]);
  assert.deepEqual(safe.map(item => [item.target, item.risk]), [
    ['danger-full-access', 'medium'],
    [undefined, 'high'],
    ['workspace-write', undefined],
    ['workspace-write', 'low'],
  ]);
  assert.equal(Object.hasOwn(safe[1], 'target'), false);
  assert.equal(Object.hasOwn(safe[2], 'risk'), false);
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
  assert.equal(approvalSummary([
    {risk:'high',by:'auto',outcome:'rejected'},
    {risk:'high',by:'lead',outcome:'rejected'},
    {risk:'high',by:'auto',outcome:'pending'},
    {risk:'medium',by:'auto',outcome:'rejected'},
  ]).highDenied, 1);
  assert.deepEqual(approvalSummary(null), {
    total: 0, highDenied: 0,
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

test('approvalModeLabel and approvalModeTitle map known modes per approval version and never guess missing ones', () => {
  assert.deepEqual(APPROVAL_MODE_LABELS, {
    sandbox: '仅审提权（旧版）',
    graded: '逐次分级',
    tiered: '分级审批',
    supervised: '逐次确认',
    strict: '仅沙箱',
  });
  assert.equal(APPROVAL_VERSION, 2);
  for (const [mode, label] of Object.entries(APPROVAL_MODE_LABELS)) {
    assert.equal(isApprovalMode(mode), true);
    assert.equal(approvalModeLabel(mode, 2), label);
    assert.match(approvalModeTitle(mode, 2), new RegExp(mode));
  }
  for (const mode of ['sandbox', 'strict']) {
    assert.equal(isLegacyApproval(mode, undefined), false);
    assert.equal(approvalModeLabel(mode), APPROVAL_MODE_LABELS[mode]);
  }
  for (const mode of ['tiered', 'supervised']) {
    assert.equal(isLegacyApproval(mode, 2), false);
    assert.equal(isLegacyApproval(mode, undefined), true);
    assert.equal(isLegacyApproval(mode, null), true);
    assert.equal(isLegacyApproval(mode, 1), true);
    assert.equal(isLegacyApproval(mode, '2'), true);
    assert.equal(approvalModeLabel(mode, 2), APPROVAL_MODE_LABELS[mode]);
    for (const legacyVersion of [undefined, null, 1, '2']) {
      assert.equal(approvalModeLabel(mode, legacyVersion), APPROVAL_MODE_LABELS[mode] + '（旧版）');
      assert.match(approvalModeTitle(mode, legacyVersion), /旧版/);
      assert.match(approvalModeTitle(mode, legacyVersion), /禁止提权/);
      assert.match(approvalModeTitle(mode, legacyVersion), /逐次/);
    }
  }
  assert.match(approvalModeTitle('sandbox', 2), /无 DSH AI/);
  assert.match(approvalModeTitle('sandbox', 2), /受限沙箱/);
  assert.match(approvalModeTitle('sandbox', 2), /原生 ask/);
  assert.match(approvalModeTitle('sandbox', 2), /仅原生提权申请交主代理审核/);
  assert.match(approvalModeTitle('sandbox', 2), /必要时转用户/);
  assert.match(approvalModeTitle('strict', 2), /无 DSH AI/);
  assert.match(approvalModeTitle('strict', 2), /禁止提权/);
  assert.match(approvalModeTitle('strict', 2), /不转交/);
  assert.doesNotMatch(approvalModeTitle('tiered', 2), /默认/);
  assert.match(approvalModeTitle('tiered', 3), /第 3 版.*桌面写任务默认/);
  assert.match(approvalModeTitle('tiered', 3), /原生 ask/);
  assert.match(approvalModeTitle('tiered', 2), /原生 ask/);
  assert.match(approvalModeTitle('tiered', 2), /仅原生提权请求触发 DSH AI 审查/);
  assert.match(approvalModeTitle('tiered', 2), /普通工具不审/);
  assert.match(approvalModeTitle('tiered', 2), /单次授权/);
  assert.match(approvalModeTitle('tiered', 2), /完全访问/);
  assert.match(approvalModeTitle('tiered', 2), /未放行的中风险交主代理/);
  assert.match(approvalModeTitle('tiered', 2), /高风险或异常拦截/);
  assert.match(approvalModeTitle('supervised', 2), /原生 ask/);
  assert.match(approvalModeTitle('supervised', 2), /每次工具调用（含原生提权）/);
  assert.match(approvalModeTitle('supervised', 2), /DSH AI/);
  assert.match(approvalModeTitle('supervised', 2), /主代理逐次确认/);
  assert.match(approvalModeTitle('supervised', 2), /高风险或异常拦截/);
  for (const mode of [undefined, null, '', 'full', 'TIERED', 'strict ', 'toString', '__proto__', 0, true, {}, '<script>']) {
    assert.equal(isApprovalMode(mode), false, String(mode));
    assert.equal(approvalModeLabel(mode), '审批模式未记录', String(mode));
    assert.equal(approvalModeLabel(mode, 2), '审批模式未记录', String(mode));
    assert.equal(approvalModeTitle(mode), '本轮审批模式未记录，不推断沙箱、原生策略或 DSH 自动审查范围', String(mode));
    assert.equal(approvalModeTitle(mode, 2), '本轮审批模式未记录，不推断沙箱、原生策略或 DSH 自动审查范围', String(mode));
  }
});

test('approval modes expose versioned native ask/never and DSH review scope without guessing', () => {
  assert.deepEqual(APPROVAL_NATIVE_LABELS, {ask: '提权需申请', never: '禁止提权'});
  assert.deepEqual(APPROVAL_REVIEW_LABELS, {
    escalation: 'DSH 自动审查 · 仅提权',
    every: 'DSH 自动审查 · 每次调用',
    off: 'DSH 自动审查 · 关闭',
    legacy: 'DSH 自动审查 · 每次调用',
  });
  const expected = {
    sandbox: {native: 'ask', review: false, scope: 'off'},
    strict: {native: 'never', review: false, scope: 'off'},
    tiered: {native: 'ask', review: true, scope: 'escalation', version: 2},
    graded: {native: 'ask', review: true, scope: 'every', version: 2},
    supervised: {native: 'ask', review: true, scope: 'every', version: 2},
  };
  for (const [mode, want] of Object.entries(expected)) {
    const version = want.version;
    assert.equal(approvalNativePolicy(mode, version), want.native, mode);
    assert.equal(approvalNativeLabel(mode, version), want.native==='ask'?'提权需申请':'禁止提权', mode);
    assert.match(approvalNativeTitle(mode, version), new RegExp(want.native), mode);
    assert.equal(approvalReviewScope(mode, version), want.scope, mode);
    assert.equal(approvalModelReview(mode, version), want.review, mode);
    assert.equal(approvalModelReviewLabel(mode, version), APPROVAL_REVIEW_LABELS[want.scope], mode);
    if (mode === 'tiered' || mode === 'supervised') {
      assert.doesNotMatch(approvalNativeTitle(mode, version), /旧版/, mode);
      assert.doesNotMatch(approvalReviewTitle(mode, version), /旧版/, mode);
    }
  }
  assert.match(approvalReviewTitle('tiered', 2), /仅原生提权请求触发 AI 审查/);
  assert.match(approvalReviewTitle('tiered', 2), /普通工具不审/);
  assert.match(approvalReviewTitle('tiered', 2), /单次授权/);
  assert.match(approvalReviewTitle('tiered', 2), /完全访问/);
  assert.match(approvalReviewTitle('tiered', 2), /未放行的中风险交主代理/);
  assert.match(approvalReviewTitle('tiered', 2), /高风险或异常拦截/);
  assert.match(approvalReviewTitle('supervised', 2), /每次工具调用（含原生提权）/);
  assert.match(approvalReviewTitle('supervised', 2), /主代理/);
  assert.match(approvalReviewTitle('supervised', 2), /高风险或异常拦截/);
  assert.match(approvalReviewTitle('sandbox', 2), /普通工具不审/);
  assert.match(approvalReviewTitle('strict', 2), /禁止提权且不转交/);
  for (const mode of ['tiered', 'supervised']) {
    for (const version of [undefined, null, 1]) {
      assert.equal(approvalNativePolicy(mode, version), 'never', mode);
      assert.equal(approvalNativeLabel(mode, version), '禁止提权', mode);
      assert.match(approvalNativeTitle(mode, version), /never/);
      assert.match(approvalNativeTitle(mode, version), /旧版/);
      assert.match(approvalNativeTitle(mode, version), /禁止提权/);
      assert.equal(approvalReviewScope(mode, version), 'legacy', mode);
      assert.equal(approvalModelReview(mode, version), true, mode);
      assert.equal(approvalModelReviewLabel(mode, version), 'DSH 自动审查 · 每次调用', mode);
      assert.match(approvalReviewTitle(mode, version), /旧版/);
      assert.match(approvalReviewTitle(mode, version), /逐次 AI/);
      assert.match(approvalReviewTitle(mode, version), /禁止提权/);
    }
  }
  for (const mode of [undefined, null, '', 'full', 'TIERED', 'toString', '__proto__', 0, true, {}]) {
    assert.equal(approvalNativePolicy(mode), null, String(mode));
    assert.equal(approvalNativeLabel(mode), '原生策略未记录', String(mode));
    assert.equal(approvalNativeTitle(mode), 'DSH 原生 ask/never 未记录', String(mode));
    assert.equal(approvalReviewScope(mode), null, String(mode));
    assert.equal(approvalModelReview(mode), null, String(mode));
    assert.equal(approvalModelReviewLabel(mode), 'DSH 自动审查未记录', String(mode));
    assert.equal(approvalReviewTitle(mode), 'DSH 自动审查未记录', String(mode));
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

test('approvalBadges renders compact DSH sandbox and scheduler policy badges by version with safe missing fallbacks', () => {
  const sandbox = approvalBadges('sandbox', 'read-only', 2);
  assert.equal(sandbox.permission.text, 'DSH 沙箱 · 仅可查看 · 提权需申请');
  assert.match(sandbox.permission.title, /DSH 实际权限：受限沙箱 · read-only（仅可查看）/);
  assert.match(sandbox.permission.title, /原生 ask/);
  assert.match(sandbox.permission.title, /DSH 自动审查：关/);
  assert.equal(sandbox.permission.mode, 'sandbox');
  assert.equal(sandbox.permission.permission, 'read-only');
  assert.equal(sandbox.permission.unknown, false);
  assert.equal(sandbox.policy.text, '审批规则 · sandbox（仅审提权，旧版）');
  assert.equal(sandbox.review.text, 'DSH 自动审查 · 关闭');
  assert.match(sandbox.policy.title, /受限沙箱/);
  assert.match(sandbox.policy.title, /原生 ask/);
  assert.match(sandbox.policy.title, /无 DSH AI/);
  assert.match(sandbox.policy.title, /主代理/);
  assert.equal(sandbox.policy.mode, 'sandbox');
  assert.equal(sandbox.policy.unknown, false);

  const strict = approvalBadges('strict', 'workspace-write', 2);
  assert.equal(strict.permission.text, 'DSH 沙箱 · 工作区内修改 · 禁止提权');
  assert.equal(strict.policy.text, '审批规则 · strict（仅沙箱）');
  assert.equal(strict.review.text, 'DSH 自动审查 · 关闭');
  assert.match(strict.policy.title, /禁止提权/);
  assert.match(strict.policy.title, /不转交/);

  const tiered = approvalBadges('tiered', 'workspace-write', 2);
  assert.equal(tiered.permission.text, 'DSH 沙箱 · 工作区内修改 · 提权需申请');
  assert.equal(tiered.policy.text, '审批规则 · tiered（分级审批）');
  assert.equal(tiered.review.text, 'DSH 自动审查 · 仅提权');
  assert.match(tiered.policy.title, /分级审批，第 2 版/);
  assert.match(tiered.policy.title, /仅原生提权请求触发 DSH AI/);
  assert.match(tiered.policy.title, /普通工具不审/);
  assert.match(tiered.policy.title, /单次授权/);
  assert.match(tiered.policy.title, /完全访问及未放行的中风险交主代理/);
  assert.match(tiered.policy.title, /高风险或异常拦截/);
  assert.doesNotMatch(JSON.stringify(tiered), /旧版/);

  const current = approvalBadges('tiered', 'workspace-write', 3);
  assert.equal(current.permission.text, tiered.permission.text);
  assert.equal(current.review.text, tiered.review.text);
  assert.match(current.policy.title, /单次放行，含完全访问/);
  assert.match(current.policy.title, /未放行的中风险交主代理/);
  assert.doesNotMatch(JSON.stringify(current), /完全访问及未放行|旧版/);

  const graded = approvalBadges('graded', 'workspace-write', 2);
  assert.equal(graded.policy.text, '审批规则 · graded（逐次分级）');
  assert.equal(graded.review.text, 'DSH 自动审查 · 每次调用');
  assert.match(graded.review.title, /高风险或异常拦截/);
  const supervised = approvalBadges('supervised', 'read-only', 2);
  assert.equal(supervised.permission.text, 'DSH 沙箱 · 仅可查看 · 提权需申请');
  assert.equal(supervised.policy.text, '审批规则 · supervised（逐次确认）');
  assert.equal(supervised.review.text, 'DSH 自动审查 · 每次调用');
  assert.match(supervised.policy.title, /每次工具调用（含原生提权）/);
  assert.match(supervised.policy.title, /DSH AI/);
  assert.match(supervised.policy.title, /主代理逐次确认/);
  assert.match(supervised.policy.title, /高风险或异常拦截/);
  assert.doesNotMatch(JSON.stringify(supervised), /旧版/);
  for (const badge of [sandbox, strict, tiered, supervised]) {
    assert.match(badge.permission.text, /^DSH 沙箱 · /);
    assert.match(badge.policy.text, /^审批规则 · /);
    assert.doesNotMatch(JSON.stringify(badge), /主代理宿主/);
  }

  for (const [mode, label] of [['tiered', '分级审批'], ['supervised', '逐次确认']]) {
    for (const legacyVersion of [undefined, null, 1]) {
      const legacy = approvalBadges(mode, 'workspace-write', legacyVersion);
      assert.equal(legacy.permission.text, 'DSH 沙箱 · 工作区内修改 · 禁止提权');
      assert.equal(legacy.policy.text,
        '审批规则 · ' + mode + '（' + label + '，旧版）');
      assert.equal(legacy.review.text, 'DSH 自动审查 · 每次调用');
      assert.match(legacy.policy.title, /旧版/);
      assert.match(legacy.permission.title, /旧版/);
      assert.match(legacy.permission.title, /禁止提权/);
      assert.match(legacy.permission.title, /逐次 AI/);
      assert.equal(legacy.permission.unknown, false);
      assert.equal(legacy.policy.unknown, false);
    }
  }

  const missing = approvalBadges(undefined, undefined);
  assert.equal(missing.permission.text, 'DSH 沙箱 · 权限未记录 · 原生策略未记录');
  assert.equal(missing.permission.title,
    'DSH 实际权限未记录 / DSH 原生 ask/never 未记录 / DSH 自动审查未记录');
  assert.equal(missing.permission.mode, 'unknown');
  assert.equal(missing.permission.permission, 'unknown');
  assert.equal(missing.permission.unknown, true);
  assert.equal(missing.policy.text, '审批规则 · 审批模式未记录');
  assert.equal(missing.review.text, 'DSH 自动审查未记录');
  assert.equal(missing.policy.title, '本轮审批模式未记录，不推断沙箱、原生策略或 DSH 自动审查范围');
  assert.equal(missing.policy.mode, 'unknown');
  assert.equal(missing.policy.unknown, true);

  const noPermission = approvalBadges('tiered', null, 2);
  assert.equal(noPermission.permission.text, 'DSH 沙箱 · 权限未记录 · 提权需申请');
  assert.equal(noPermission.permission.permission, 'unknown');
  assert.equal(noPermission.permission.unknown, true);
  assert.equal(noPermission.policy.text, '审批规则 · tiered（分级审批）');
  assert.equal(noPermission.review.text, 'DSH 自动审查 · 仅提权');
  const noMode = approvalBadges('full', 'read-only');
  assert.equal(noMode.permission.text, 'DSH 沙箱 · 仅可查看 · 原生策略未记录');
  assert.equal(noMode.permission.mode, 'unknown');
  assert.equal(noMode.policy.text, '审批规则 · 审批模式未记录');
  assert.equal(noMode.review.text, 'DSH 自动审查未记录');
  assert.equal(noMode.policy.unknown, true);

  const unsafe = JSON.stringify(approvalBadges('<img src=x onerror=alert(1)>', '<script>alert(1)</script>', 2));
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

test('approvalHistory preserves target and risk together on records and steps', () => {
  const t1 = '2025-02-03T04:05:07.000Z';
  const t2 = '2025-02-03T04:05:08.000Z';
  const t3 = '2025-02-03T04:05:09.000Z';
  const events = [
    entry({id: uuid(21), tool: 'write', stage: 'lead', outcome: 'pending', by: 'lead',
      updated: t1, event: 'native_ask', target: 'danger-full-access', risk: 'medium'}),
    entry({id: uuid(21), tool: 'write', stage: 'lead', outcome: 'pending', by: 'lead',
      updated: t2, event: 'lead_wait', target: 'danger-full-access', risk: 'medium'}),
    entry({id: uuid(21), tool: 'write', stage: 'closed', outcome: 'allowed', by: 'lead',
      updated: t3, event: 'allow', target: 'danger-full-access', risk: 'medium'}),
  ];
  const result = approvalHistory(events);
  assert.equal(result.length, 1);
  assert.equal(result[0].target, 'danger-full-access');
  assert.equal(result[0].risk, 'medium');
  assert.deepEqual(result[0].steps, [
    {event: 'native_ask', by: 'lead', updated: t1, risk: 'medium', target: 'danger-full-access'},
    {event: 'lead_wait', by: 'lead', updated: t2, risk: 'medium', target: 'danger-full-access'},
    {event: 'allow', by: 'lead', updated: t3, risk: 'medium', target: 'danger-full-access'},
  ]);

  const partial = approvalHistory([
    entry({id: uuid(22), tool: 'write', stage: 'auto', outcome: 'pending', by: 'auto',
      updated: t1, event: 'start', target: 'workspace-write'}),
    entry({id: uuid(22), tool: 'write', stage: 'lead', outcome: 'pending', by: 'lead',
      updated: t2, event: 'native_ask', target: 'arbitrary', risk: 'high'}),
    entry({id: uuid(22), tool: 'write', stage: 'closed', outcome: 'rejected', by: 'lead',
      updated: t3, event: 'deny', target: 'workspace-write', risk: 'extreme'}),
  ]);
  assert.equal(partial[0].target, 'workspace-write');
  assert.equal(Object.hasOwn(partial[0], 'risk'), false);
  assert.deepEqual(partial[0].steps, [
    {event: 'start', by: 'auto', updated: t1, target: 'workspace-write'},
    {event: 'native_ask', by: 'lead', updated: t2, risk: 'high'},
    {event: 'deny', by: 'lead', updated: t3, target: 'workspace-write'},
  ]);
  assert.equal(Object.hasOwn(partial[0].steps[1], 'target'), false);
  assert.equal(Object.hasOwn(partial[0].steps[1], 'risk'), true);
});

test('dashboard exposes sanitized approvals in detail/round views and only waiting state in list', async t => {
  const base = mkdtempSync(join(tmpdir(), 'approvals-'));
  process.env.DISPATCHER_HOME = base;
  const {createDashboard} = await import('../skills/dsh-dispatcher/scripts/dashboard.mjs');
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
  const approvalDir = writeTask('approval-task', {status:'running',pid:process.pid,approvalVersion:2, approvals: currentRecords});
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
  assert.equal(detail.approvalVersion,2);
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
  assert.equal(roundOne.approvalVersion,undefined);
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
  const panel = readFileSync(new URL('../skills/dsh-dispatcher/web/panel.js', import.meta.url), 'utf8');
  const css = readFileSync(new URL('../skills/dsh-dispatcher/web/style.css', import.meta.url), 'utf8');
  const dashboard = readFileSync(new URL('../skills/dsh-dispatcher/scripts/dashboard.mjs', import.meta.url), 'utf8');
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

test('panel shows DSH sandbox and scheduler policy as three compact badges beside the detail title', () => {
  const panel = readFileSync(new URL('../skills/dsh-dispatcher/web/panel.js', import.meta.url), 'utf8');
  const css = readFileSync(new URL('../skills/dsh-dispatcher/web/style.css', import.meta.url), 'utf8');
  const html = readFileSync(new URL('../skills/dsh-dispatcher/web/index.html', import.meta.url), 'utf8');
  assert.match(panel, /approvalModeLabel/);
  assert.match(panel, /approvalModeTitle/);
  assert.match(panel, /approvalBadges/);
  assert.match(panel, /approval-mode dsh-mode/);
  assert.match(panel, /approval-mode policy-mode/);
  assert.match(panel, /\$\('name'\)\.after\(dshModeBadge,\s*reviewModeBadge,\s*policyModeBadge\)/);
  assert.match(panel, /showApprovalMode\(j\.approval,\s*j\.permission,\s*j\.approvalVersion\)/);
  assert.match(panel, /approvalBadges\(mode,permission,approvalVersion\)/);
  assert.match(panel, /approvalModeLabel\(mode,approvalVersion\)/);
  assert.match(panel, /approvalModeTitle\(mode,approvalVersion\)/);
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
  // Host snapshot stays a separate label outside the DSH/scheduler badges.
  assert.match(panel, /const hostLabel=el\('span','host-permissions'\)/);
  assert.match(panel, /\$\('meta'\)\.after\(hostLabel\)/);
  assert.match(panel, /hostLabel\.textContent=leadLabel\(j\.lead\)/);
  assert.match(panel, /主代理宿主权限快照（仅展示）/);
});

test('panel labels native_ask as a native request handed to the lead without unrated wording', () => {
  const panel = readFileSync(new URL('../skills/dsh-dispatcher/web/panel.js', import.meta.url), 'utf8');
  const block = panel.match(/const historyLabels=\{([\s\S]*?)\};/);
  assert.ok(block, 'historyLabels block');
  const native = block[1].match(/native_ask:'([^']+)'/);
  assert.ok(native, 'native_ask label');
  assert.match(native[1], /原生/);
  assert.match(native[1], /主代理/);
  assert.doesNotMatch(native[1], /模型|AI|审查/i);
  assert.doesNotMatch(native[1], /未评级/);
  assert.doesNotMatch(panel, /未评级/);
  assert.match(panel, /historyLabels\[step\.event\]/);
  assert.match(panel, /批准本次调用/);
  assert.match(panel, /拒绝本次调用/);
  assert.match(panel, /historySteps\(r,\s*mode,\s*approvalVersion\)/);
  assert.match(panel, /单次完全访问必须由主代理复核/);
  assert.match(panel, /DSH 开始审查提权申请/);
  assert.match(panel, /旧版 DSH 逐次自动审查/);
  assert.match(panel, /const legacy=isLegacyApproval\(mode,approvalVersion\)/);
});

test('panel keeps target and risk together, shows history steps and explains empty approval records', () => {
  const panel = readFileSync(new URL('../skills/dsh-dispatcher/web/panel.js', import.meta.url), 'utf8');
  const css = readFileSync(new URL('../skills/dsh-dispatcher/web/style.css', import.meta.url), 'utf8');
  assert.match(panel, /const targetLabels=\{'workspace-write':'申请工作区写入','danger-full-access':'申请单次完全访问'\}/);
  assert.match(panel, /const riskLabels=\{low:'低风险',medium:'中风险',high:'高风险'\}/);
  assert.match(panel, /const target=targetLabels\[r\.target\];\s*if\(target\)name\.append\(el\('span','risk',target\)\)/);
  assert.match(panel, /const risk=riskLabels\[r\.risk\];\s*if\(risk\)name\.append\(el\('span','risk',risk\)\)/);
  assert.match(panel, /riskLabels\[step\.risk\]/);
  assert.match(panel, /approvalEmptyNote\(mode,approvalVersion,unavailable\)/);
  assert.match(panel, /本轮无审批记录/);
  assert.match(panel, /本轮审批历史不可用/);
  assert.match(panel, /approvalCard\(visible,previous,j\.reviewTokens,j\.approval,d\.historyUnavailable,j\.approvalVersion\)/);
  assert.match(css, /\.approvalsEmpty\b/);
  assert.match(css, /\.approvalNone\b/);
  assert.match(css, /\.reviewSteps \.stepMeta\b/);
});

test('panel adds a clickable detail toggle and shows redacted operation, advice, reason, verdict and process', () => {
  const panel = readFileSync(new URL('../skills/dsh-dispatcher/web/panel.js', import.meta.url), 'utf8');
  const css = readFileSync(new URL('../skills/dsh-dispatcher/web/style.css', import.meta.url), 'utf8');
  assert.match(panel, /const detailValue=value=>typeof value==='string'&&value\.trim\(\)\?value:'未记录'/);
  assert.match(panel, /const decisionValue=value=>value==='allow'\?'建议允许':value==='deny'\?'建议拒绝':'未记录'/);
  assert.match(panel, /function approvalDetail\(r,mode,approvalVersion,hasSteps\)/);
  assert.match(panel, /line\('操作摘要',detailValue\(r\.operation\)\)/);
  assert.match(panel, /line\('AI 建议',decisionValue\(r\.decision\)\)/);
  assert.match(panel, /line\('DSH 拒绝原因',.*detailValue\(r\.reason\)\)/);
  assert.match(panel, /line\('最终裁决',verdictLabel\(r\)\)/);
  assert.match(panel, /el\('div','approvalProcessTitle','审批过程'\)/);
  assert.match(panel, /historySteps\(r,mode,approvalVersion\)/);
  assert.match(panel, /el\('p','historyNote','未记录'\)/);
  assert.match(panel, /const call=el\('details','reviewCall'\)/);
  assert.match(panel, /const row=el\('summary','approvalRow '\+\(r\.outcome\|\|''\)\)/);
  assert.match(panel, /const toggle=el\('span','approvalToggle'\)/);
  assert.match(panel, /toggle\.append\(el\('span','toggleClosed','查看详情'\),el\('span','toggleOpen','收起'\)\)/);
  assert.match(panel, /row\.append\(stamp,name,state,toggle\)/);
  assert.match(panel, /call\.open=opened\.get\(String\(i\)\)\?\?\(list\.length===1 \|\| r\.stage==='lead' \|\| r\.stage==='user'\)/);
  assert.doesNotMatch(panel, /<button[^>]*approval/i);
  assert.doesNotMatch(panel, /innerHTML|insertAdjacentHTML|outerHTML/);
  assert.match(css, /\.approvalDetail\b/);
  assert.match(css, /\.approvalFacts\b/);
  assert.match(css, /\.approvalProcessTitle\b/);
  assert.match(css, /\.approvalToggle\b/);
  assert.match(css, /\.reviewCall\[open\]>summary \.approvalToggle \.toggleOpen\{display:inline\}/);
  assert.match(css, /@container \(max-width:530px\)\{[\s\S]*\.approvalRow\{grid-template-columns:58px minmax\(0,1fr\) auto auto/);
  assert.match(css, /\.approvalDetail\{padding-left:0\}/);
});

test('approvalHistory keeps redacted detail fields out of the shared public conversion', () => {
  const historyAt = '2025-02-03T04:05:07.000Z';
  const raw = entry({
    id: uuid(33),
    updated: historyAt,
    event: 'native_ask',
    operation: 'OPERATION_DETAIL',
    decision: 'allow',
    reason: 'REASON_DETAIL',
  });
  const history = approvalHistory([raw]);
  assert.equal(history.length, 1);
  assert.equal('operation' in history[0], false);
  assert.equal('decision' in history[0], false);
  assert.equal('reason' in history[0], false);
  const serialized = JSON.stringify(history);
  for (const hidden of ['OPERATION_DETAIL', 'REASON_DETAIL', 'decision']) {
    assert.equal(serialized.includes(hidden), false, hidden);
  }
});

test('inactive approvals retain history without live reminders',()=>{
  const rows=[{stage:'lead',outcome:'pending',steps:[{event:'lead_wait'}]}];
  for(const job of [{status:'interrupted'},{status:'running',cancelling:true},{status:'failed'}]){
    const view=visibleApprovals(rows,job);
    assert.equal(view[0].outcome,'inactive');
    assert.deepEqual(view[0].steps,rows[0].steps);
    assert.equal(approvalSummary(view).waiting.lead,0);
  }
  assert.equal(approvalSummary(visibleApprovals(rows,{status:'running'})).waiting.lead,1);
});

test('historical high-risk requests cannot produce actionable reminders',()=>{
  const rows=[{stage:'lead',risk:'high',outcome:'pending'}];
  assert.deepEqual(waitingStages(rows),[]);
  assert.equal(visibleApprovals(rows,{status:'running'})[0].outcome,'inactive');
});
