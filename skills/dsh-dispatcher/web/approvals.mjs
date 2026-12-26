// Read-only approval ledger helpers shared by the dashboard and the panel.
// Only whitelisted status fields leave the server; approval IDs and execution
// details (commands, arguments, reasons, paths) are deliberately discarded.

export const MAX_APPROVALS = 80;
export const APPROVAL_VERSION = 2;

export const APPROVAL_STAGES = Object.freeze(['auto', 'lead', 'user', 'closed']);
export const APPROVAL_OUTCOMES = Object.freeze([
  'pending', 'allowed', 'rejected', 'cancelled', 'expired', 'error',
]);
export const APPROVAL_ACTORS = Object.freeze(['auto', 'lead', 'user', 'system']);
const APPROVAL_EVENTS = Object.freeze([
  'start', 'auto_allow', 'auto_ask', 'auto_deny', 'native_ask', 'lead_wait', 'escalate',
  'allow', 'deny', 'blocked', 'unsafe', 'error', 'expired', 'cancelled',
]);

export const APPROVAL_ACTOR_LABELS = Object.freeze({
  auto: '自动', lead: '主代理', user: '用户', system: '系统',
});
export const APPROVAL_OUTCOME_LABELS = Object.freeze({
  pending: '等待中', allowed: '已允许', rejected: '已拒绝',
  cancelled: '已取消', expired: '已过期', error: '出错',
});
export const APPROVAL_STAGE_LABELS = Object.freeze({
  auto: '自动策略', lead: '主代理', user: '用户', closed: '已关闭',
});
export const APPROVAL_PERMISSION_LABELS = Object.freeze({
  'read-only': '仅可查看',
  'workspace-write': '工作区内修改',
});
export const APPROVAL_PERMISSION_MISSING = '权限未记录';
export const APPROVAL_MODE_LABELS = Object.freeze({
  sandbox: '仅审提权（旧版）', graded: '逐次分级',
  tiered: '分级审批', supervised: '逐次确认', strict: '仅沙箱',
});
export const APPROVAL_MODE_MISSING = '审批模式未记录';
export const APPROVAL_NATIVE_LABELS = Object.freeze({
  ask: '提权需申请', never: '禁止提权',
});
export const APPROVAL_NATIVE_MISSING = '原生策略未记录';
export const APPROVAL_REVIEW_LABELS = Object.freeze({
  escalation: 'DSH 自动审查 · 仅提权',
  every: 'DSH 自动审查 · 每次调用',
  off: 'DSH 自动审查 · 关闭',
  legacy: 'DSH 自动审查 · 每次调用',
});
export const APPROVAL_REVIEW_MISSING = 'DSH 自动审查未记录';

const APPROVAL_NATIVE_TITLES = Object.freeze({
  ask: 'DSH 原生 ask：仅在申请额外权限时交主代理审核，必要时转用户',
  never: 'DSH 原生 never：不弹出原生提权询问',
});

export function isApprovalPermission(permission) {
  return typeof permission === 'string' && Object.hasOwn(APPROVAL_PERMISSION_LABELS, permission);
}

export function approvalPermissionLabel(permission) {
  return isApprovalPermission(permission) ? APPROVAL_PERMISSION_LABELS[permission] : APPROVAL_PERMISSION_MISSING;
}

export function approvalPermissionTitle(permission) {
  return isApprovalPermission(permission)
    ? 'DSH 实际权限：受限沙箱 · ' + permission + '（' + APPROVAL_PERMISSION_LABELS[permission] + '）'
    : 'DSH 实际权限未记录';
}

export function isApprovalMode(mode) {
  return typeof mode === 'string' && Object.hasOwn(APPROVAL_MODE_LABELS, mode);
}

export function isLegacyApproval(mode, approvalVersion) {
  return (mode === 'tiered' || mode === 'supervised') && approvalVersion !== APPROVAL_VERSION && !(mode==='tiered'&&approvalVersion===3);
}

export function approvalModeLabel(mode, approvalVersion) {
  if (!isApprovalMode(mode)) return APPROVAL_MODE_MISSING;
  const label = APPROVAL_MODE_LABELS[mode];
  return isLegacyApproval(mode, approvalVersion) ? label + '（旧版）' : label;
}

export function approvalModeTitle(mode, approvalVersion) {
  if (!isApprovalMode(mode)) return '本轮审批模式未记录，不推断沙箱、原生策略或 DSH 自动审查范围';
  if (isLegacyApproval(mode, approvalVersion)) {
    return mode === 'tiered'
      ? '调度器审批策略 tiered（分级审批，旧版）：受限沙箱 + 禁止提权（无原生 ask）；每次工具经 DSH AI 逐次审查，低风险与明确允许的中风险自动放行，未放行的中风险交主代理，高风险、提权或异常拦截'
      : '调度器审批策略 supervised（逐次确认，旧版）：受限沙箱 + 禁止提权（无原生 ask）；每次工具经 DSH AI 逐次审查并交主代理逐次确认，高风险、提权或异常拦截';
  }
  if(mode==='tiered'&&approvalVersion===3)return 'tiered 分级审批 · 第 3 版 · 桌面写任务默认 · 受限沙箱 + 原生 ask。'+approvalReviewTitle(mode,approvalVersion);
  if (mode === 'graded') return '调度器策略 graded（逐次分级）。' + approvalReviewTitle(mode, approvalVersion);
  if (mode === 'sandbox') return '调度器审批策略 sandbox（仅审提权，限历史任务）：受限沙箱 + 原生 ask，无 DSH AI 自动审查；仅原生提权申请交主代理审核，必要时转用户';
  if (mode === 'strict') return '调度器审批策略 strict（仅沙箱）：受限沙箱 + 原生 never，禁止提权且无 DSH AI 自动审查，不转交主代理或用户';
  if (mode === 'tiered') return '调度器审批策略 tiered（分级审批，第 2 版）：受限沙箱 + 原生 ask；仅原生提权请求触发 DSH AI 审查，普通工具不审；低/中风险允许可单次授权，完全访问及未放行的中风险交主代理，高风险或异常拦截';
  return '调度器审批策略 supervised（逐次确认）：受限沙箱 + 原生 ask；每次工具调用（含原生提权）均经 DSH AI 审查并交主代理逐次确认，高风险或异常拦截';
}

export function approvalNativePolicy(mode, approvalVersion) {
  if (!isApprovalMode(mode)) return null;
  if (mode === 'sandbox') return 'ask';
  if (mode === 'strict') return 'never';
  return approvalVersion === APPROVAL_VERSION || (mode==='tiered'&&approvalVersion===3) ? 'ask' : 'never';
}

export function approvalNativeLabel(mode, approvalVersion) {
  const policy = approvalNativePolicy(mode, approvalVersion);
  return policy ? APPROVAL_NATIVE_LABELS[policy] : APPROVAL_NATIVE_MISSING;
}

export function approvalNativeTitle(mode, approvalVersion) {
  const policy = approvalNativePolicy(mode, approvalVersion);
  if (!policy) return 'DSH 原生 ask/never 未记录';
  if (policy === 'never') {
    return isLegacyApproval(mode, approvalVersion)
      ? 'DSH 原生 never（旧版）：禁止提权，不弹出原生提权询问'
      : APPROVAL_NATIVE_TITLES.never;
  }
  if (mode === 'sandbox') return APPROVAL_NATIVE_TITLES.ask;
  return 'DSH 原生 ask：受限沙箱仅在申请额外权限时弹出原生提权申请，由 DSH AI 与调度器策略处理';
}

export function approvalReviewScope(mode, approvalVersion) {
  if (!isApprovalMode(mode)) return null;
  if (isLegacyApproval(mode, approvalVersion)) return 'legacy';
  if (mode === 'sandbox' || mode === 'strict') return 'off';
  return mode === 'tiered' ? 'escalation' : 'every';
}

export function approvalModelReview(mode, approvalVersion) {
  const scope = approvalReviewScope(mode, approvalVersion);
  if (scope === null) return null;
  return scope !== 'off';
}

export function approvalModelReviewLabel(mode, approvalVersion) {
  const scope = approvalReviewScope(mode, approvalVersion);
  return scope ? APPROVAL_REVIEW_LABELS[scope] : APPROVAL_REVIEW_MISSING;
}

export function approvalReviewTitle(mode, approvalVersion) {
  const scope = approvalReviewScope(mode, approvalVersion);
  if (scope === null) return APPROVAL_REVIEW_MISSING;
  if (scope === 'off') {
    return mode === 'strict'
      ? 'DSH 自动审查：关；禁止提权且不转交主代理或用户'
      : 'DSH 自动审查：关；普通工具不审，仅原生提权申请交主代理审核，必要时转用户';
  }
  if (scope === 'legacy') {
    return mode === 'tiered'
      ? 'DSH 自动审查（旧版）：每次工具调用逐次 AI 审查；禁止提权。低风险与明确允许的中风险自动放行，未放行中风险交主代理，高风险或异常拦截'
      : 'DSH 自动审查（旧版）：每次工具调用逐次 AI 审查并交主代理逐次确认；禁止提权，高风险或异常拦截';
  }
  if (mode === 'graded') return 'DSH 逐次审查。低、中风险且明确允许时自动通过。未放行的中风险和低、中风险的单次完全访问交主代理复核。高风险或异常拦截。';
  if(mode==='tiered'&&approvalVersion===3)return '仅提权时审查。低、中风险且 AI 明确允许时单次放行，含完全访问。未放行的中风险交主代理，高风险或异常拦截。';
  if (scope === 'escalation') {
    return 'DSH 自动审查范围：仅原生提权请求触发 AI 审查，普通工具不审；低/中风险允许可单次授权，完全访问及未放行的中风险交主代理，高风险或异常拦截';
  }
  return 'DSH 自动审查范围：每次工具调用（含原生提权）均经 DSH AI 审查并交主代理逐次确认，高风险或异常拦截';
}

export function approvalBadges(mode, permission, approvalVersion) {
  const knownMode = isApprovalMode(mode);
  const knownPermission = isApprovalPermission(permission);
  const nativeLabel = approvalNativeLabel(mode, approvalVersion);
  const permissionText = [
    'DSH 沙箱',
    knownPermission ? APPROVAL_PERMISSION_LABELS[permission] : '权限未记录',
    nativeLabel,
  ].join(' · ');
  const policyText = [
    '审批规则',
    knownMode ? mode + '（' + approvalModeLabel(mode, approvalVersion).replace('（旧版）','，旧版') + '）' : APPROVAL_MODE_MISSING,
  ].join(' · ');
  return {
    permission: {
      text: permissionText,
      title: [
        approvalPermissionTitle(permission),
        approvalNativeTitle(mode, approvalVersion),
        approvalReviewTitle(mode, approvalVersion),
      ].join(' / '),
      mode: knownMode ? mode : 'unknown',
      permission: knownPermission ? permission : 'unknown',
      unknown: !knownMode || !knownPermission,
    },
    review: {
      text: approvalModelReviewLabel(mode, approvalVersion),
      title: approvalReviewTitle(mode, approvalVersion),
      mode: knownMode ? mode : 'unknown',
      unknown: !knownMode,
    },
    policy: {
      text: policyText,
      title: approvalModeTitle(mode, approvalVersion),
      mode: knownMode ? mode : 'unknown',
      unknown: !knownMode,
    },
  };
}

// Host permissions are a display-only snapshot supplied by the lead agent.
// Never accept free-form environment values, paths, rules or command lines.
const leadFields={
  agent:{codex:'Codex',claude:'Claude Code',other:'其他主代理'},
  sandbox:{'read-only':'只读','workspace-write':'工作区写入','danger-full-access':'完全访问'},
  policy:{'on-request':'按需申请','on-failure':'失败时申请',untrusted:'不受信任时申请',never:'禁止提权'},
  reviewer:{auto_review:'自动复核',user:'用户复核'}
};
export function leadSnapshot(raw){
  if(!raw||typeof raw!=='object'||Array.isArray(raw))return null;
  const entries=Object.entries(raw);
  if(!entries.length||entries.some(([k,v])=>!Object.hasOwn(leadFields,k)||typeof v!=='string'||!Object.hasOwn(leadFields[k],v)))return null;
  return Object.fromEntries(entries);
}
export function leadLabel(raw){
  const lead=leadSnapshot(raw);
  if(!lead)return '主代理宿主权限未记录';
  return ['主代理',...Object.keys(leadFields).filter(k=>Object.hasOwn(lead,k)).map(k=>leadFields[k][lead[k]])].join(' · ');
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TOOL_NAME = /^[A-Za-z][A-Za-z0-9_.-]{0,63}$/;
const ISO_TIME = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,3})?(?:Z|([+-])(\d{2}):(\d{2}))$/;
const MONTH_DAYS = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

const has = (value, key) => Object.hasOwn(value, key);
const member = (list, value) => typeof value === 'string' && list.includes(value);

function isoTime(value) {
  if (typeof value !== 'string') return false;
  const match = ISO_TIME.exec(value);
  if (!match) return false;
  const [, year, month, day, hour, minute, second, , offsetHour, offsetMinute] = match;
  const y = Number(year), m = Number(month), d = Number(day);
  if (m < 1 || m > 12 || d < 1 || Number(hour) > 23 || Number(minute) > 59 || Number(second) > 59) return false;
  const leap = y % 4 === 0 && (y % 100 !== 0 || y % 400 === 0);
  if (d > (m === 2 && leap ? 29 : MONTH_DAYS[m - 1])) return false;
  if (offsetHour !== undefined && (Number(offsetHour) > 23 || Number(offsetMinute) > 59)) return false;
  return Number.isFinite(Date.parse(value));
}

function publicEntry(entry) {
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return null;
  const values = ['id', 'tool', 'stage', 'outcome', 'by', 'at', 'updated'];
  if (!values.every(key => has(entry, key))) return null;
  if (typeof entry.id !== 'string' || !UUID.test(entry.id)) return null;
  if (typeof entry.tool !== 'string' || !TOOL_NAME.test(entry.tool)) return null;
  if (!member(APPROVAL_STAGES, entry.stage)) return null;
  if (!member(APPROVAL_OUTCOMES, entry.outcome)) return null;
  if (!member(APPROVAL_ACTORS, entry.by)) return null;
  if (!isoTime(entry.at) || !isoTime(entry.updated)) return null;
  return {
    tool: entry.tool, stage: entry.stage, outcome: entry.outcome,
    by: entry.by, at: entry.at, updated: entry.updated,
    ...(['workspace-write','danger-full-access'].includes(entry.target)?{target:entry.target}:{}),
    ...(['low','medium','high'].includes(entry.risk)?{risk:entry.risk}:{}),
  };
}

export function sanitizeApprovals(raw) {
  if (!Array.isArray(raw)) return [];
  return raw.slice(-MAX_APPROVALS).map(publicEntry).filter(Boolean);
}

export function approvalHistory(events) {
  if (!Array.isArray(events)) return [];
  const groups = new Map();
  const order = [];
  for (const raw of events) {
    const entry = publicEntry(raw);
    if (!entry || !member(APPROVAL_EVENTS, raw.event)) continue;
    let group = groups.get(raw.id);
    if (!group) {
      group = { tool: entry.tool, at: entry.at, last: entry, steps: [] };
      groups.set(raw.id, group);
      order.push(group);
    } else if (group.tool !== entry.tool || group.at !== entry.at) {
      continue;
    }
    group.last = entry;
    const step = { event: raw.event, by: entry.by, updated: entry.updated };
    if (entry.risk !== undefined) step.risk = entry.risk;
    if (entry.target !== undefined) step.target = entry.target;
    group.steps.push(step);
  }
  return order.map(group => ({ ...group.last, steps: group.steps }));
}

export function waitingStages(approvals) {
  if (!Array.isArray(approvals)) return [];
  const waiting = new Set();
  for (const entry of approvals) {
    if (entry && entry.risk !== 'high' && entry.outcome === 'pending' && (entry.stage === 'lead' || entry.stage === 'user')) {
      waiting.add(entry.stage);
    }
  }
  return ['lead', 'user'].filter(stage => waiting.has(stage));
}

export function approvalSummary(approvals) {
  const list = Array.isArray(approvals) ? approvals : [];
  let highDenied = 0;
  const by = {auto: 0, lead: 0, user: 0, system: 0};
  const waiting = {lead: 0, user: 0};
  for (const entry of list) {
    if (entry?.risk === 'high' && entry.by === 'auto' && entry.outcome === 'rejected') highDenied++;
    if (entry && has(by, entry.by)) by[entry.by]++;
    if (entry && entry.outcome === 'pending' &&
        (entry.stage === 'lead' || entry.stage === 'user')) waiting[entry.stage]++;
  }
  return {total: list.length, by, waiting, highDenied};
}

// Present unresolved historical steps without inventing a final decision.
export function visibleApprovals(records,job) {
  if (!records) return records;
  const stopped=job.status!=='running' || job.cancelling;
  return records.map(r=>r.outcome==='pending' && (stopped || r.risk==='high') ? {...r,stage:'closed',outcome:'inactive'} : r);
}

export function approvalStatus(approval) {
  if (!approval || typeof approval !== 'object') return '未知';
  if (approval.outcome === 'pending') {
    if (approval.stage === 'lead') return '等待主代理';
    if (approval.stage === 'user') return '等待用户';
    if (approval.stage === 'auto') return '自动处理中';
    return '等待中';
  }
  return Object.hasOwn(APPROVAL_OUTCOME_LABELS, approval.outcome)
    ? APPROVAL_OUTCOME_LABELS[approval.outcome] : '未知';
}
