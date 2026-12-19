import test from 'node:test';
import assert from 'node:assert/strict';
import {phase, group, viewOf} from '../web/filter.mjs';

const job = (overrides = {}) => ({
  id: 'job-1',
  title: '默认任务',
  project: '默认项目',
  workspaceId: '1111111111111111',
  status: 'running',
  ...overrides,
});

test('phase and group follow panel.js status rules', () => {
  assert.equal(phase(job({status: 'running'})), 'running');
  assert.equal(group(job({status: 'running'})), 'running');

  assert.equal(phase(job({status: 'reported', review: 'accept'})), 'accepted');
  assert.equal(group(job({status: 'reported', review: 'accept'})), 'accepted');

  assert.equal(phase(job({status: 'reported', review: 'revise'})), 'revise');
  assert.equal(group(job({status: 'reported', review: 'revise'})), 'issues');

  assert.equal(phase(job({status: 'reported'})), 'pending');
  assert.equal(phase(job({status: 'reported', review: 'other'})), 'pending');
  assert.equal(group(job({status: 'reported'})), 'pending');

  for (const status of ['failed', 'timeout', 'cancelled', 'interrupted', 'mystery']) {
    assert.equal(phase(job({status})), status);
    assert.equal(group(job({status})), 'issues');
  }
});

test('workspaces group by id, label by project, sort in Chinese order and disambiguate names', () => {
  const all = [
    job({id: '1', project: '同名项目', workspaceId: '1111111111111111', status: 'running'}),
    job({id: '2', project: '同名项目', workspaceId: '2222222222222222', status: 'reported', review: 'accept'}),
    job({id: '3', project: '同名项目', workspaceId: '1111111111111111', status: 'failed'}),
    job({id: '4', project: '历史项目', status: 'pending'}),
    job({id: '5', project: '后端', workspaceId: '3333333333333333', status: 'running'}),
    job({id: '6', project: '前端', workspaceId: '4444444444444444', status: 'running'}),
  ];
  delete all[3].workspaceId;
  const {workspaces} = viewOf(all);

  assert.deepEqual(workspaces.map(w => w.label), [
    '后端',
    '历史项目',
    '前端',
    '同名项目 (111111)',
    '同名项目 (222222)',
  ]);
  assert.deepEqual(workspaces.map(w => [w.id, w.count]), [
    ['3333333333333333', 1],
    ['unknown', 1],
    ['4444444444444444', 1],
    ['1111111111111111', 2],
    ['2222222222222222', 1],
  ]);
  for (const w of workspaces) assert.deepEqual(Object.keys(w).sort(), ['count', 'id', 'label']);
  assert(!workspaces.some(w => w.id === '' || w.label === '全部'));

  const labelOf = (result, id) => result.workspaces.find(w => w.id === id)?.label;
  const reversed = viewOf([...all].reverse());
  assert.equal(labelOf(reversed, '1111111111111111'), labelOf({workspaces}, '1111111111111111'));
  assert.equal(labelOf(reversed, '2222222222222222'), labelOf({workspaces}, '2222222222222222'));
});

test('workspace and query filter before independent counts and status rows', () => {
  const all = [
    job({id: 'a1', title: '修复登录', project: '前端', workspaceId: '1111111111111111', status: 'running'}),
    job({id: 'a2', title: 'Upgrade API', project: '服务端', workspaceId: '2222222222222222', status: 'reported', review: 'accept'}),
    job({id: 'a3', title: '登录页测试', project: '前端', workspaceId: '1111111111111111', status: 'reported', review: 'revise'}),
    job({id: 'a4', title: '超时任务', project: '服务端', workspaceId: '2222222222222222', status: 'timeout'}),
    job({id: 'a5', title: '等待验收', project: '前端', workspaceId: '1111111111111111', status: 'reported'}),
  ];
  const selected = viewOf(all, {workspace: '1111111111111111', selected: 'a5'});
  assert.equal(selected.workspace, '1111111111111111');
  assert.deepEqual(selected.counts, {all: 3, running: 1, pending: 1, accepted: 0, issues: 1});
  assert.deepEqual(selected.rows.map(j => j.id), ['a1', 'a3', 'a5']);
  assert.equal(selected.selected, 'a5');
  assert.deepEqual(selected.workspaces.map(w => w.count).sort(), [2, 3]);

  const issues = viewOf(all, {workspace: '1111111111111111', filter: 'issues', selected: 'a5'});
  assert.deepEqual(issues.counts, {all: 3, running: 1, pending: 1, accepted: 0, issues: 1});
  assert.deepEqual(issues.rows.map(j => j.id), ['a3']);
  assert.equal(issues.selected, 'a3');

  const accepted = viewOf(all, {workspace: '1111111111111111', filter: 'accepted', selected: 'a1'});
  assert.deepEqual(accepted.rows, []);
  assert.equal(accepted.selected, '');
  assert.deepEqual(accepted.counts, {all: 3, running: 1, pending: 1, accepted: 0, issues: 1});

  const switched = viewOf(all, {workspace: '1111111111111111', selected: 'a2'});
  assert.equal(switched.selected, 'a1');
});

test('query trims, lowercases and matches id, title or project with workspace', () => {
  const all = [
    job({id: 'Alpha-1', title: '修复登录', project: 'Frontend', workspaceId: '1111111111111111', status: 'running'}),
    job({id: 'Beta-2', title: 'Write Docs', project: 'Backend', workspaceId: '2222222222222222', status: 'running'}),
    job({id: 'Gamma-3', title: '修复支付', project: 'Frontend', workspaceId: '1111111111111111', status: 'reported', review: 'accept'}),
  ];
  const byProject = viewOf(all, {query: '  FRONT '});
  assert.deepEqual(byProject.rows.map(j => j.id), ['Alpha-1', 'Gamma-3']);
  assert.deepEqual(byProject.counts, {all: 2, running: 1, pending: 0, accepted: 1, issues: 0});
  assert.equal(byProject.workspace, '');

  const byTitle = viewOf(all, {query: '登录'});
  assert.deepEqual(byTitle.rows.map(j => j.id), ['Alpha-1']);

  const byId = viewOf(all, {query: 'beta-2'});
  assert.deepEqual(byId.rows.map(j => j.id), ['Beta-2']);

  const combined = viewOf(all, {workspace: '1111111111111111', query: 'front', filter: 'running'});
  assert.deepEqual(combined.counts, {all: 2, running: 1, pending: 0, accepted: 1, issues: 0});
  assert.deepEqual(combined.rows.map(j => j.id), ['Alpha-1']);

  const excluded = viewOf(all, {workspace: '1111111111111111', query: 'backend', selected: 'Gamma-3'});
  assert.deepEqual(excluded.counts, {all: 0, running: 0, pending: 0, accepted: 0, issues: 0});
  assert.deepEqual(excluded.rows, []);
  assert.equal(excluded.selected, '');

  const blank = viewOf(all, {query: '   '});
  assert.deepEqual(blank.rows.map(j => j.id), ['Alpha-1', 'Beta-2', 'Gamma-3']);
});

test('filter selects each status group without reordering or touching counts', () => {
  const all = [
    job({id: 'run', status: 'running'}),
    job({id: 'ok', status: 'reported', review: 'accept'}),
    job({id: 'revise', status: 'reported', review: 'revise'}),
    job({id: 'pending-1', status: 'reported'}),
    job({id: 'pending-2', status: 'reported', review: 'other'}),
    job({id: 'failed', status: 'failed'}),
    job({id: 'timeout', status: 'timeout'}),
    job({id: 'cancelled', status: 'cancelled'}),
    job({id: 'interrupted', status: 'interrupted'}),
    job({id: 'mystery', status: 'mystery'}),
  ];
  const expected = {all: 10, running: 1, pending: 2, accepted: 1, issues: 6};
  assert.deepEqual(viewOf(all).counts, expected);
  assert.deepEqual(viewOf(all, {filter: 'all'}).rows.map(j => j.id), all.map(j => j.id));
  for (const status of ['running', 'pending', 'accepted', 'issues']) {
    const view = viewOf(all, {filter: status});
    assert.deepEqual(view.counts, expected);
    assert(view.rows.every(j => group(j) === status));
    assert.deepEqual(view.rows.map(j => j.id), all.filter(j => group(j) === status).map(j => j.id));
  }
});

test('invalid workspace falls back to all and unknown is selectable only when present', () => {
  const all = [
    job({id: 'one', project: '甲', workspaceId: '1111111111111111'}),
    job({id: 'two', project: '乙', workspaceId: '2222222222222222', status: 'failed'}),
  ];
  const invalid = viewOf(all, {workspace: 'missing', selected: 'two'});
  assert.equal(invalid.workspace, '');
  assert.deepEqual(invalid.rows.map(j => j.id), ['one', 'two']);
  assert.deepEqual(invalid.counts, {all: 2, running: 1, pending: 0, accepted: 0, issues: 1});
  assert.equal(invalid.selected, 'two');

  const noUnknown = viewOf(all, {workspace: 'unknown'});
  assert.equal(noUnknown.workspace, '');
  assert.equal(noUnknown.rows.length, 2);

  const legacy = job({id: 'old', project: '旧项目', status: 'reported'});
  delete legacy.workspaceId;
  const withUnknown = viewOf([legacy, ...all], {workspace: 'unknown'});
  assert.equal(withUnknown.workspace, 'unknown');
  assert.deepEqual(withUnknown.rows.map(j => j.id), ['old']);
  assert.deepEqual(withUnknown.counts, {all: 1, running: 0, pending: 1, accepted: 0, issues: 0});
  assert.equal(withUnknown.selected, 'old');
});

test('empty lists return empty selection and zero counts', () => {
  assert.deepEqual(viewOf([]), {
    workspaces: [],
    workspace: '',
    counts: {all: 0, running: 0, pending: 0, accepted: 0, issues: 0},
    rows: [],
    selected: '',
  });
  assert.deepEqual(viewOf([], {workspace: 'missing', query: 'x', filter: 'running', selected: 'x'}), {
    workspaces: [],
    workspace: '',
    counts: {all: 0, running: 0, pending: 0, accepted: 0, issues: 0},
    rows: [],
    selected: '',
  });
});

test('viewOf does not mutate input and preserves row references and order', () => {
  const all = [
    job({id: 'first', project: 'B', workspaceId: '2222222222222222', status: 'running'}),
    job({id: 'second', project: 'A', workspaceId: '1111111111111111', status: 'reported', review: 'accept'}),
    job({id: 'third', project: 'B', workspaceId: '2222222222222222', status: 'failed'}),
  ];
  const snapshot = JSON.stringify(all);
  all.forEach(item => Object.freeze(item));
  Object.freeze(all);

  const view = viewOf(all, {workspace: '2222222222222222', query: 'b', filter: 'all', selected: 'third'});
  assert.notEqual(view.rows, all);
  assert.equal(view.rows[0], all[0]);
  assert.equal(view.rows[1], all[2]);
  assert.deepEqual(view.rows.map(j => j.id), ['first', 'third']);
  assert.equal(view.selected, 'third');
  assert.equal(JSON.stringify(all), snapshot);
});
