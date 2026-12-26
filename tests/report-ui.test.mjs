import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  OUTCOME_LABELS,
  OUTCOME_TONES,
  SEVERITY_LABELS,
  formatValue,
  parseReport,
} from '../skills/dsh-dispatcher/web/report.mjs';

const panel = () => readFileSync(new URL('../skills/dsh-dispatcher/web/panel.js', import.meta.url), 'utf8');
const css = () => readFileSync(new URL('../skills/dsh-dispatcher/web/style.css', import.meta.url), 'utf8');
const dashboard = () => readFileSync(new URL('../skills/dsh-dispatcher/scripts/dashboard.mjs', import.meta.url), 'utf8');

test('parseReport keeps legacy prose, lists and non-JSON code fences as text', () => {
  const samples = [
    '自由文本报告\n第二行',
    '[完成] 已修复登录问题',
    '[ ] 待办事项',
    '- 列表项 `code`',
    '```js\nconst x = 1;\n```',
    '```\n普通代码块\n```',
    '  前面有说明\n没有 JSON',
    '',
    '   ',
  ];
  for (const text of samples) {
    const model = parseReport(text);
    assert.equal(model.kind, 'text', text);
    assert.equal(model.raw, text);
    assert.equal(Object.hasOwn(model, 'value'), false);
  }
  assert.equal(parseReport(null).kind, 'text');
  assert.equal(parseReport(undefined).raw, '');
});

test('parseReport turns known report JSON into readable Chinese sections without losing fields', () => {
  const report = {
    outcome: 'completed',
    summary: '修复登录并补充测试\n第二行',
    skipped: ['真实浏览器验证'],
    risks: ['测试覆盖范围有限'],
    blockers: [],
    changedFiles: ['skills/dsh-dispatcher/web/report.mjs', 'tests/report-ui.test.mjs'],
    checks: [
      { command: 'node --test tests/report-ui.test.mjs', exitCode: 0 },
      { command: 'node --test tests/dashboard.test.mjs', exitCode: 1 },
      { command: 'node --test tests/old.test.mjs' },
      'legacy check',
    ],
    findings: [
      { severity: 'high', location: 'web/panel.js:1', impact: '影响说明', evidence: '证据说明', extra: '保留' },
      { severity: 'weird', location: 'x', impact: 'i', evidence: 'e' },
      'raw finding',
    ],
    sources: ['report.mjs:1', 'docs/permissions.md:10'],
    hypotheses: ['可能是缓存'],
    custom: { nested: [1, 2] },
  };
  const text = '```json\n' + JSON.stringify(report) + '\n```';
  const model = parseReport(text);

  assert.deepEqual(OUTCOME_LABELS, { completed: '已完成', partial: '部分完成', blocked: '受阻' });
  assert.deepEqual(OUTCOME_TONES, { completed: 'ok', partial: 'warn', blocked: 'err' });
  assert.deepEqual(SEVERITY_LABELS, { critical: '严重', high: '高', medium: '中', low: '低', info: '提示' });
  assert.equal(model.kind, 'report');
  assert.equal(model.raw, text);
  assert.deepEqual(model.outcome, { value: 'completed', label: '已完成', tone: 'ok', known: true });
  assert.deepEqual(model.summary, { text: report.summary, formatted: false });
  assert.deepEqual(model.skipped, [{ text: '真实浏览器验证', json: false }]);
  assert.deepEqual(model.risks, [{ text: '测试覆盖范围有限', json: false }]);
  assert.deepEqual(model.blockers, []);
  assert.deepEqual(model.changedFiles.map(item => item.text), report.changedFiles);
  assert.equal(model.checks.length, 4);
  assert.deepEqual(model.checks[0], {
    structured: true,
    command: 'node --test tests/report-ui.test.mjs',
    exitKnown: true,
    exitCode: 0,
    exitText: '退出码 0',
    tone: 'ok',
    extra: [],
  });
  assert.equal(model.checks[1].exitText, '退出码 1');
  assert.equal(model.checks[1].exitCode, 1);
  assert.equal(model.checks[1].tone, 'err');
  assert.equal(model.checks[2].exitKnown, false);
  assert.equal(model.checks[2].exitText, '退出码未记录');
  assert.equal(model.checks[2].tone, 'unknown');
  assert.equal(model.checks[3].structured, false);
  assert.equal(model.checks[3].command, 'legacy check');
  assert.equal(model.checks[3].exitText, '退出码未记录');
  assert.equal(model.findings.length, 3);
  assert.equal(model.findings[0].severity.label, '高');
  assert.equal(model.findings[0].severity.tone, 'err');
  assert.equal(model.findings[0].location.text, 'web/panel.js:1');
  assert.equal(model.findings[0].impact.text, '影响说明');
  assert.equal(model.findings[0].evidence.text, '证据说明');
  assert.deepEqual(model.findings[0].extra, [{ key: 'extra', text: '保留' }]);
  assert.equal(model.findings[1].severity.known, false);
  assert.equal(model.findings[1].severity.label, 'weird');
  assert.equal(model.findings[2].structured, false);
  assert.equal(model.findings[2].text, 'raw finding');
  assert.deepEqual(model.sources, report.sources.map(text => ({ text, json: false })));
  assert.deepEqual(model.hypotheses, report.hypotheses.map(text => ({ text, json: false })));
  assert.equal(model.extra.length, 1);
  assert.equal(model.extra[0].key, 'custom');
  assert.match(model.extra[0].text, /"nested"/);
  assert.match(model.extra[0].text, /2/);
});

test('parseReport accepts plain, fenced, padded and BOM-prefixed report JSON', () => {
  const body = JSON.stringify({
    outcome: 'partial',
    summary: '部分完成',
    skipped: [],
    risks: ['风险'],
    blockers: ['阻塞'],
  });
  const samples = [
    body,
    ` \n${body}\n `,
    `\`\`\`json\n${body}\n\`\`\``,
    `\`\`\`JSON ${body}\`\`\``,
    `\`\`\`\n${body}\n\`\`\``,
    `\uFEFF${body}`,
  ];
  for (const text of samples) {
    const model = parseReport(text);
    assert.equal(model.kind, 'report', text);
    assert.equal(model.raw, text);
    assert.deepEqual(model.outcome, { value: 'partial', label: '部分完成', tone: 'warn', known: true });
    assert.deepEqual(model.skipped, []);
    assert.deepEqual(model.risks, [{ text: '风险', json: false }]);
    assert.deepEqual(model.blockers, [{ text: '阻塞', json: false }]);
  }
});

test('parseReport keeps malformed JSON as its original text and does not mislabel legacy brackets', () => {
  const malformed = [
    '{"outcome":"completed","summary":"cut',
    '```json\n{"outcome": "completed",}\n```',
    '```json\nnot json\n```',
    '```\n{"outcome": "completed",}\n```',
    '[{"a":1}',
    '```json\n```',
  ];
  for (const text of malformed) {
    const model = parseReport(text);
    assert.equal(model.kind, 'malformed', text);
    assert.equal(model.raw, text);
  }
  for (const text of ['[完成] 已修复', '[ ] 待办', '[exit code: 1]']) {
    assert.equal(parseReport(text).kind, 'text', text);
  }
});

test('parseReport preserves unknown JSON and nonconforming report fields', () => {
  const unknownText = '{"foo":"bar","nested":{"list":[1,true,null]}}';
  const unknown = parseReport(unknownText);
  assert.equal(unknown.kind, 'json');
  assert.equal(unknown.raw, unknownText);
  assert.deepEqual(unknown.value, { foo: 'bar', nested: { list: [1, true, null] } });
  assert.match(formatValue(unknown.value), /"foo": "bar"/);
  assert.match(formatValue(unknown.value), /true/);

  const array = parseReport('[1,2,3]');
  assert.equal(array.kind, 'json');
  assert.deepEqual(array.value, [1, 2, 3]);

  const fencedPrimitive = parseReport('```json\n"just text"\n```');
  assert.equal(fencedPrimitive.kind, 'json');
  assert.equal(fencedPrimitive.value, 'just text');

  const report = {
    outcome: 'mystery',
    summary: { text: '结构化摘要' },
    risks: '单个风险',
    blockers: [{ code: 'B1' }],
    changedFiles: [{ file: 'x' }],
    checks: { command: 'npm test', exitCode: '0', note: '额外' },
    findings: { severity: 'CRITICAL', location: 'a:1', impact: 'i', evidence: 'e' },
    unknowns: [1, 2],
  };
  const text = JSON.stringify(report);
  const model = parseReport(text);
  assert.equal(model.kind, 'report');
  assert.equal(model.raw, text);
  assert.equal(model.outcome.known, false);
  assert.equal(model.outcome.tone, 'unknown');
  assert.match(model.outcome.label, /mystery/);
  assert.equal(model.summary.formatted, true);
  assert.match(model.summary.text, /结构化摘要/);
  assert.deepEqual(model.risks, [{ text: '单个风险', json: false }]);
  assert.equal(model.blockers.length, 1);
  assert.equal(model.blockers[0].json, true);
  assert.match(model.blockers[0].text, /"code": "B1"/);
  assert.equal(model.changedFiles.length, 1);
  assert.equal(model.changedFiles[0].json, true);
  assert.equal(model.checks.length, 1);
  assert.equal(model.checks[0].exitKnown, false);
  assert.match(model.checks[0].exitText, /0/);
  assert.deepEqual(model.checks[0].extra, [{ key: 'note', text: '额外' }]);
  assert.equal(model.findings.length, 1);
  assert.equal(model.findings[0].severity.known, true);
  assert.equal(model.findings[0].severity.label, '严重');
  assert.deepEqual(model.findings[0].extra, []);
  assert.deepEqual(model.extra, [{ key: 'unknowns', text: formatValue([1, 2]) }]);

  const partial = parseReport(JSON.stringify({ summary: '只有摘要', findings: [], checks: [] }));
  assert.equal(partial.kind, 'report');
  assert.equal(partial.outcome, null);
  assert.deepEqual(partial.findings, []);
  assert.deepEqual(partial.checks, []);
  assert.equal(partial.skipped, null);
});

test('panel renders DSH final reports with safe DOM and collapsible source', () => {
  const source = panel();
  assert.match(source, /from '\.\/report\.mjs'/);
  assert.match(source, /parseReport/);
  assert.match(source, /formatValue/);
  assert.match(source, /function reportCard\(text\)/);
  assert.match(source, /reportCard\(content\)/);
  assert.match(source, /messageCard\('DSH'[\s\S]{0,400}d\.reply,d\.replyTruncated,[\s\S]{0,180},true\)\);/);
  assert.match(source, /查看报告原文/);
  assert.match(source, /查看原文/);
  assert.match(source, /回复不是合法 JSON 报告，以下按原文显示。/);
  assert.match(source, /未识别的 JSON 内容，按格式化文本显示。/);
  assert.match(source, /'审查发现（'\+model\.findings\.length\+'）'/);
  assert.match(source, /'变更文件（'\+model\.changedFiles\.length\+'）'/);
  assert.match(source, /'验证命令（'\+model\.checks\.length\+'）'/);
  assert.match(source, /'其他字段'/);
  assert.match(source, /check\.exitText/);
  assert.match(source, /check\.command/);
  assert.doesNotMatch(source, /innerHTML|insertAdjacentHTML|outerHTML|document\.write|eval\(|new Function/);
  assert.match(dashboard(), /'report\.mjs'/);
});

test('report styles preserve the panel look and collapse controls on mobile', () => {
  const styles = css();
  assert.match(styles, /\.report\{white-space:normal\}/);
  assert.match(styles, /\.reportOutcome\.ok\{/);
  assert.match(styles, /\.reportOutcome\.warn\{/);
  assert.match(styles, /\.reportOutcome\.err\{/);
  assert.match(styles, /\.reportList li\{/);
  assert.match(styles, /\.checkExit\.ok\{/);
  assert.match(styles, /\.checkExit\.err\{/);
  assert.match(styles, /\.checkCommand\{/);
  assert.match(styles, /\.reportFinding\{/);
  assert.match(styles, /\.findingSeverity\.err\{/);
  assert.match(styles, /\.reportExtra\{/);
  assert.match(styles, /\.report \.reportRaw\{/);
  assert.match(styles, /\.reportSource>summary\{/);
  assert.match(styles, /@container \(max-width:530px\)\{\s*\.reportExtra\{grid-template-columns:1fr/);
  assert.match(styles, /\.findingField\{display:block\}/);
  assert.match(styles, /\.checkHead\{display:block\}/);
});
