// Read-only presentation helpers for DSH final JSON reports.
// Reports are untrusted text. Parsing is only for display: unknown fields,
// malformed JSON and legacy prose are preserved verbatim for the collapsible
// source view, and the panel builds DOM nodes with text only.

export const OUTCOME_LABELS = Object.freeze({
  completed: '已完成',
  partial: '部分完成',
  blocked: '受阻',
});
export const OUTCOME_TONES = Object.freeze({
  completed: 'ok',
  partial: 'warn',
  blocked: 'err',
});
export const SEVERITY_LABELS = Object.freeze({
  critical: '严重',
  high: '高',
  medium: '中',
  low: '低',
  info: '提示',
});
const SEVERITY_TONES = Object.freeze({
  critical: 'err',
  high: 'err',
  medium: 'warn',
  low: 'muted',
  info: 'muted',
});
const KNOWN_KEYS = Object.freeze([
  'outcome', 'summary', 'skipped', 'risks', 'blockers',
  'changedFiles', 'checks', 'findings', 'sources', 'hypotheses',
]);

export function formatValue(value) {
  if (typeof value === 'string') return value;
  if (value === undefined) return '';
  try {
    const text = JSON.stringify(value, null, 2);
    return text === undefined ? String(value) : text;
  } catch {
    return String(value);
  }
}

function compactValue(value) {
  if (typeof value === 'string') return JSON.stringify(value);
  try {
    const text = JSON.stringify(value);
    return text === undefined ? String(value) : text;
  } catch {
    return String(value);
  }
}

function textField(value) {
  if (typeof value === 'string') return {text: value, formatted: false};
  return {text: formatValue(value), formatted: true};
}

function listField(value) {
  if (value === undefined) return null;
  const items = Array.isArray(value) ? value : [value];
  return items.map(item => typeof item === 'string'
    ? {text: item, json: false}
    : {text: formatValue(item), json: true});
}

function outcomeField(value) {
  if (value === undefined) return null;
  if (typeof value === 'string' && Object.hasOwn(OUTCOME_LABELS, value)) {
    return {value, label: OUTCOME_LABELS[value], tone: OUTCOME_TONES[value], known: true};
  }
  const raw = typeof value === 'string' ? value : formatValue(value);
  return {value, label: '未知结果：' + raw, tone: 'unknown', known: false};
}

function normalizeChecks(value) {
  if (value === undefined) return null;
  const items = Array.isArray(value) ? value : [value];
  return items.map(item => {
    if (item && typeof item === 'object' && !Array.isArray(item)) {
      const command = item.command;
      const hasCommand = Object.hasOwn(item, 'command');
      const hasExit = Object.hasOwn(item, 'exitCode');
      let commandText;
      if (typeof command === 'string' && command.trim()) commandText = command;
      else if (!hasCommand || command === undefined) commandText = '未记录命令';
      else if (typeof command === 'string') commandText = '（空命令）';
      else commandText = formatValue(command);
      const exitCode = item.exitCode;
      const exitKnown = hasExit && Number.isInteger(exitCode);
      const exitText = exitKnown
        ? '退出码 ' + exitCode
        : hasExit && exitCode !== undefined
          ? '退出码无效：' + compactValue(exitCode)
          : '退出码未记录';
      const tone = exitKnown ? (exitCode === 0 ? 'ok' : 'err') : 'unknown';
      const extra = Object.keys(item)
        .filter(key => key !== 'command' && key !== 'exitCode')
        .map(key => ({key, text: formatValue(item[key])}));
      return {
        structured: true,
        command: commandText,
        exitKnown,
        exitCode: exitKnown ? exitCode : null,
        exitText,
        tone,
        extra,
      };
    }
    const commandText = typeof item === 'string'
      ? (item.trim() ? item : '（空命令）')
      : formatValue(item);
    return {
      structured: false,
      command: commandText,
      exitKnown: false,
      exitCode: null,
      exitText: '退出码未记录',
      tone: 'unknown',
      extra: [],
    };
  });
}

function normalizeFindings(value) {
  if (value === undefined) return null;
  const items = Array.isArray(value) ? value : [value];
  const fields = ['severity', 'location', 'impact', 'evidence'];
  return items.map(item => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      return {
        structured: false,
        text: typeof item === 'string' ? item : formatValue(item),
        severity: null, location: null, impact: null, evidence: null, extra: [],
      };
    }
    const present = fields.filter(key => Object.hasOwn(item, key));
    if (!present.length) {
      return {
        structured: false,
        text: formatValue(item),
        severity: null, location: null, impact: null, evidence: null, extra: [],
      };
    }
    let severity = null;
    if (Object.hasOwn(item, 'severity') && item.severity !== undefined) {
      const raw = item.severity;
      if (typeof raw === 'string') {
        const key = raw.trim().toLowerCase();
        const known = Object.hasOwn(SEVERITY_LABELS, key);
        severity = {
          value: raw,
          label: known ? SEVERITY_LABELS[key] : raw,
          tone: known ? SEVERITY_TONES[key] : 'unknown',
          known,
        };
      } else {
        severity = {value: raw, label: formatValue(raw), tone: 'unknown', known: false};
      }
    }
    const field = key => Object.hasOwn(item, key) && item[key] !== undefined
      ? textField(item[key]) : null;
    const extra = Object.keys(item)
      .filter(key => !fields.includes(key))
      .map(key => ({key, text: formatValue(item[key])}));
    return {
      structured: true,
      text: null,
      severity,
      location: field('location'),
      impact: field('impact'),
      evidence: field('evidence'),
      extra,
    };
  });
}

function reportModel(raw, data) {
  const extra = Object.keys(data)
    .filter(key => !KNOWN_KEYS.includes(key))
    .map(key => ({key, text: formatValue(data[key])}));
  return {
    kind: 'report',
    raw,
    outcome: outcomeField(data.outcome),
    summary: Object.hasOwn(data, 'summary') && data.summary !== undefined
      ? textField(data.summary) : null,
    skipped: listField(data.skipped),
    risks: listField(data.risks),
    blockers: listField(data.blockers),
    changedFiles: listField(data.changedFiles),
    sources: listField(data.sources),
    hypotheses: listField(data.hypotheses),
    checks: normalizeChecks(data.checks),
    findings: normalizeFindings(data.findings),
    extra,
  };
}

function strongJsonLike(text) {
  if (text.startsWith('{')) return true;
  if (!text.startsWith('[')) return false;
  return /^\[\s*(?:[{\["\-]|\d|true\b|false\b|null\b)/.test(text);
}

export function parseReport(text) {
  const raw = typeof text === 'string' ? text : text == null ? '' : String(text);
  const trimmed = raw.replace(/^\uFEFF/, '').trim();
  if (!trimmed) return {kind: 'text', raw};
  let candidate = trimmed;
  let declaredJson = false;
  let jsonLike = false;
  const fence = /^```[ \t]*([A-Za-z0-9_-]*)[ \t]*([\s\S]*?)```$/i.exec(trimmed);
  if (fence) {
    const language = fence[1].toLowerCase();
    if (language && language !== 'json') return {kind: 'text', raw};
    candidate = fence[2].trim();
    declaredJson = language === 'json';
    jsonLike = declaredJson || candidate.startsWith('{') || candidate.startsWith('[');
    if (!jsonLike) return {kind: 'text', raw};
  } else {
    jsonLike = candidate.startsWith('{') || candidate.startsWith('[');
    if (!jsonLike) return {kind: 'text', raw};
  }
  let data;
  try {
    data = JSON.parse(candidate);
  } catch {
    if (declaredJson || strongJsonLike(candidate)) return {kind: 'malformed', raw};
    return {kind: 'text', raw};
  }
  if (Array.isArray(data)) return {kind: 'json', raw, value: data};
  if (data && typeof data === 'object') {
    if (KNOWN_KEYS.some(key => Object.hasOwn(data, key))) return reportModel(raw, data);
    return {kind: 'json', raw, value: data};
  }
  if (declaredJson) return {kind: 'json', raw, value: data};
  return {kind: 'text', raw};
}
