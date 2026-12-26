import test from 'node:test';
import assert from 'node:assert/strict';
import {reviewNotes} from '../skills/dsh-dispatcher/web/overview.mjs';
import {phase, group, parentOf, viewOf} from '../skills/dsh-dispatcher/web/filter.mjs';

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

test('failed task acceptance has a distinct label in the accepted group',()=>{
  const reviewed=job({status:'failed',review:'accept'});
  assert.equal(phase(reviewed),'rechecked');
  const rows=[reviewed,job({id:'open',status:'failed',review:'revise'})];
  const result=viewOf(rows,{filter:'accepted'});
  assert.deepEqual(result.rows,[reviewed]);
  assert.equal(result.counts.accepted,1);
  assert.equal(result.counts.issues,1);
  for(const status of ['timeout','cancelled','interrupted'])assert.equal(group(job({status,review:'accept'})),'issues');
});

test('review notes preserve the original error and show evidence after independent acceptance',()=>{
  const el=(tag,cls,text='')=>({text,append(...nodes){this.text+=nodes.map(n=>n.text).join(' ');}});
  const j=job({status:'failed',attempt:1,errorCode:'OUT_OF_SCOPE',flags:['missing_checks']});
  const open=[];
  reviewNotes(el,open,j,{},String);
  assert.match(open[0].text,/复核 job-1 第 1 轮/);
  const done=[];
  reviewNotes(el,done,{...j,review:'accept'},{reviews:[{verdict:'accept',reason:'independent',evidence:'checked'}]},String);
  const text=done.map(n=>n.text).join(' ');
  for(const term of ['OUT_OF_SCOPE','已复核通过','independent','checked','原报告提示'])assert.ok(text.includes(term));
  assert.doesNotMatch(text,/可请主代理|请核对/);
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
    parents: [],
    parent: '',
    counts: {all: 0, running: 0, pending: 0, accepted: 0, issues: 0},
    rows: [],
    selected: '',
  });
  assert.deepEqual(viewOf([], {workspace: 'missing', query: 'x', filter: 'running', selected: 'x'}), {
    workspaces: [],
    workspace: '',
    parents: [],
    parent: '',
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

test('parentOf returns parentId when present and ungrouped otherwise', () => {
  assert.equal(parentOf(job({parentId: '1111111111111111-parent-a', parentTitle: '主任务'})), '1111111111111111-parent-a');
  for (const parentId of [undefined, null, '', '   ', 123, {}]) {
    assert.equal(parentOf(job({parentId})), 'ungrouped');
  }
  assert.equal(parentOf(undefined), 'ungrouped');
  assert.equal(parentOf({}), 'ungrouped');
});

test('parents are grouped by workspace, follow task order and ignore query, status and parent', () => {
  const w1 = '1111111111111111';
  const w2 = '2222222222222222';
  const all = [
    job({id: 't1', project: '前端', workspaceId: w1, parentId: `${w1}-b`, parentTitle: '修复登录', status: 'running'}),
    job({id: 't2', project: '后端', workspaceId: w2, parentId: `${w2}-a`, parentTitle: '修复登录', status: 'failed'}),
    job({id: 't3', project: '前端', workspaceId: w1, parentId: `${w1}-a`, parentTitle: '发布准备', status: 'reported', review: 'accept'}),
    job({id: 't4', project: '前端', workspaceId: w1, parentId: `${w1}-b`, parentTitle: '修复登录', status: 'reported'}),
  ];

  const scoped = viewOf(all, {workspace: w1});
  assert.deepEqual(scoped.parents, [
    {id: `${w1}-b`, label: '修复登录', count: 2},
    {id: `${w1}-a`, label: '发布准备', count: 1},
  ]);
  for (const options of [
    {workspace: w1, query: '不存在'},
    {workspace: w1, filter: 'accepted'},
    {workspace: w1, parent: `${w1}-a`, selected: 't4'},
  ]) {
    assert.deepEqual(viewOf(all, options).parents, scoped.parents);
  }

  const everything = viewOf(all);
  assert.deepEqual(everything.parents, [
    {id: `${w1}-b`, label: '修复登录 · 前端', count: 2},
    {id: `${w2}-a`, label: '修复登录 · 后端', count: 1},
    {id: `${w1}-a`, label: '发布准备 · 前端', count: 1},
  ]);
  for (const p of everything.parents) assert.deepEqual(Object.keys(p).sort(), ['count', 'id', 'label']);
});

test('parents disambiguate equal titles by id and always put ungrouped last', () => {
  const w1 = '1111111111111111';
  const w2 = '2222222222222222';
  const all = [
    job({id: 'a', project: '前端', workspaceId: w1, parentId: 'aaaaaaaaaaaaaaaa', parentTitle: '同名主任务', status: 'failed'}),
    job({id: 'old-1', project: '前端', workspaceId: w1, status: 'running'}),
    job({id: 'b', project: '前端', workspaceId: w1, parentId: 'bbbbbbbbbbbbbbbb', parentTitle: '同名主任务', status: 'reported', review: 'accept'}),
    job({id: 'c', project: '后端', workspaceId: w2, parentId: 'cccccccccccccccc', parentTitle: '同名主任务', status: 'reported'}),
    job({id: 'old-2', project: '后端', workspaceId: w2, status: 'failed'}),
  ];

  const scoped = viewOf(all, {workspace: w1});
  assert.deepEqual(scoped.parents, [
    {id: 'aaaaaaaaaaaaaaaa', label: '同名主任务 (aaaaaa)', count: 1},
    {id: 'bbbbbbbbbbbbbbbb', label: '同名主任务 (bbbbbb)', count: 1},
    {id: 'ungrouped', label: '未分组', count: 1},
  ]);

  const everything = viewOf(all);
  assert.deepEqual(everything.parents, [
    {id: 'aaaaaaaaaaaaaaaa', label: '同名主任务 · 前端 (aaaaaa)', count: 1},
    {id: 'bbbbbbbbbbbbbbbb', label: '同名主任务 · 前端 (bbbbbb)', count: 1},
    {id: 'cccccccccccccccc', label: '同名主任务 · 后端', count: 1},
    {id: 'ungrouped', label: '未分组', count: 2},
  ]);

  const legacy = viewOf(all, {workspace: w1, parent: 'ungrouped'});
  assert.equal(legacy.parent, 'ungrouped');
  assert.deepEqual(legacy.rows.map(j => j.id), ['old-1']);
  assert.deepEqual(legacy.counts, {all: 1, running: 1, pending: 0, accepted: 0, issues: 0});
});

test('a real parent titled like ungrouped is disambiguated while legacy stays 未分组', () => {
  const all = [
    job({id: 'real', parentId: '1111111111111111', parentTitle: '未分组', status: 'running'}),
    job({id: 'old', status: 'failed'}),
  ];
  const scoped = viewOf(all, {workspace: '1111111111111111'});
  assert.deepEqual(scoped.parents, [
    {id: '1111111111111111', label: '未分组 (111111)', count: 1},
    {id: 'ungrouped', label: '未分组', count: 1},
  ]);
  assert.deepEqual(viewOf(all).parents, [
    {id: '1111111111111111', label: '未分组 · 默认项目', count: 1},
    {id: 'ungrouped', label: '未分组', count: 1},
  ]);
  assert.deepEqual(viewOf(all, {parent: '1111111111111111'}).rows.map(j => j.id), ['real']);
  assert.deepEqual(viewOf(all, {parent: 'ungrouped'}).rows.map(j => j.id), ['old']);
});

test('parent selection filters before query, counts and status while supporting parentTitle search', () => {
  const w1 = '1111111111111111';
  const w2 = '2222222222222222';
  const all = [
    job({id: 'p1-run', title: '登录修复', project: '前端', workspaceId: w1, parentId: 'p1', parentTitle: '登录主任务', status: 'running'}),
    job({id: 'p1-ok', title: '登录验收', project: '前端', workspaceId: w1, parentId: 'p1', parentTitle: '登录主任务', status: 'reported', review: 'accept'}),
    job({id: 'p1-wait', title: '登录待审', project: '前端', workspaceId: w1, parentId: 'p1', parentTitle: '登录主任务', status: 'reported'}),
    job({id: 'p2-run', title: '支付修复', project: '前端', workspaceId: w1, parentId: 'p2', parentTitle: '支付主任务', status: 'running'}),
    job({id: 'p2-bad', title: '支付超时', project: '前端', workspaceId: w1, parentId: 'p2', parentTitle: '支付主任务', status: 'timeout'}),
    job({id: 'p3-run', title: '后端任务', project: '服务端', workspaceId: w2, parentId: 'p3', parentTitle: '后端主任务', status: 'running'}),
  ];

  const selectedParent = viewOf(all, {workspace: w1, parent: 'p1'});
  assert.equal(selectedParent.parent, 'p1');
  assert.deepEqual(selectedParent.counts, {all: 3, running: 1, pending: 1, accepted: 1, issues: 0});
  assert.deepEqual(selectedParent.rows.map(j => j.id), ['p1-run', 'p1-ok', 'p1-wait']);
  assert.equal(selectedParent.selected, 'p1-run');
  assert.deepEqual(
    Object.fromEntries(selectedParent.workspaces.map(w => [w.id, w.count])),
    {[w1]: 5, [w2]: 1},
  );

  const kept = viewOf(all, {workspace: w1, parent: 'p1', selected: 'p1-wait'});
  assert.equal(kept.selected, 'p1-wait');

  const running = viewOf(all, {workspace: w1, parent: 'p1', filter: 'running', selected: 'p1-wait'});
  assert.deepEqual(running.counts, {all: 3, running: 1, pending: 1, accepted: 1, issues: 0});
  assert.deepEqual(running.rows.map(j => j.id), ['p1-run']);
  assert.equal(running.selected, 'p1-run');

  const emptyStatus = viewOf(all, {workspace: w1, parent: 'p1', filter: 'issues', selected: 'p1-run'});
  assert.deepEqual(emptyStatus.rows, []);
  assert.equal(emptyStatus.selected, '');

  const byParentTitle = viewOf(all, {query: '支付主任务'});
  assert.deepEqual(byParentTitle.rows.map(j => j.id), ['p2-run', 'p2-bad']);
  assert.deepEqual(byParentTitle.counts, {all: 2, running: 1, pending: 0, accepted: 0, issues: 1});

  const parentAndQuery = viewOf(all, {workspace: w1, parent: 'p1', query: '支付主任务', selected: 'p1-run'});
  assert.equal(parentAndQuery.parent, 'p1');
  assert.deepEqual(parentAndQuery.counts, {all: 0, running: 0, pending: 0, accepted: 0, issues: 0});
  assert.deepEqual(parentAndQuery.rows, []);
  assert.equal(parentAndQuery.selected, '');

  const combined = viewOf(all, {workspace: w1, parent: 'p2', query: '支付', filter: 'issues', selected: 'p2-run'});
  assert.equal(combined.parent, 'p2');
  assert.deepEqual(combined.counts, {all: 2, running: 1, pending: 0, accepted: 0, issues: 1});
  assert.deepEqual(combined.rows.map(j => j.id), ['p2-bad']);
  assert.equal(combined.selected, 'p2-bad');

  const crossWorkspace = viewOf(all, {workspace: w1, parent: 'p3', selected: 'p3-run'});
  assert.equal(crossWorkspace.parent, '');
  assert.deepEqual(crossWorkspace.rows.map(j => j.id), ['p1-run', 'p1-ok', 'p1-wait', 'p2-run', 'p2-bad']);
  assert.equal(crossWorkspace.selected, 'p1-run');

  const invalid = viewOf(all, {workspace: w1, parent: 'missing', selected: 'p2-bad'});
  assert.equal(invalid.parent, '');
  assert.equal(invalid.selected, 'p2-bad');
  assert.equal(viewOf(all, {workspace: w1, parent: ''}).parent, '');
});

test('tasks without parent fields remain compatible under ungrouped', () => {
  const w1 = '1111111111111111';
  const w2 = '2222222222222222';
  const all = [
    job({id: 'old-1', title: '旧任务一', project: '旧项目', workspaceId: w1, status: 'running'}),
    job({id: 'old-2', title: '旧任务二', project: '旧项目', workspaceId: w1, status: 'failed'}),
    job({id: 'old-3', title: '旧任务三', project: '另一项目', workspaceId: w2, status: 'reported', review: 'accept'}),
  ];
  for (const item of all) {
    delete item.parentId;
    delete item.parentTitle;
  }

  const everything = viewOf(all);
  assert.deepEqual(everything.parents, [{id: 'ungrouped', label: '未分组', count: 3}]);
  assert.equal(everything.parent, '');
  assert.deepEqual(everything.rows.map(j => j.id), ['old-1', 'old-2', 'old-3']);
  assert.deepEqual(everything.counts, {all: 3, running: 1, pending: 0, accepted: 1, issues: 1});

  const scoped = viewOf(all, {workspace: w1});
  assert.deepEqual(scoped.parents, [{id: 'ungrouped', label: '未分组', count: 2}]);

  const onlyLegacy = viewOf(all, {workspace: w1, parent: 'ungrouped', filter: 'issues'});
  assert.equal(onlyLegacy.parent, 'ungrouped');
  assert.deepEqual(onlyLegacy.counts, {all: 2, running: 1, pending: 0, accepted: 0, issues: 1});
  assert.deepEqual(onlyLegacy.rows.map(j => j.id), ['old-2']);
  assert.equal(onlyLegacy.selected, 'old-2');

  const noMatch = viewOf(all, {parent: 'ungrouped', query: '不存在', selected: 'old-1'});
  assert.equal(noMatch.parent, 'ungrouped');
  assert.deepEqual(noMatch.rows, []);
  assert.equal(noMatch.selected, '');

  const invalid = viewOf(all, {parent: 'missing', selected: 'old-2'});
  assert.equal(invalid.parent, '');
  assert.equal(invalid.selected, 'old-2');
});

test('mixed parent and legacy tasks keep parent options stable across searches', () => {
  const w1 = '1111111111111111';
  const all = [
    job({id: 'new-1', title: '新任务', project: '项目', workspaceId: w1, parentId: 'parent-1', parentTitle: '新主任务', status: 'running'}),
    job({id: 'old-1', title: '旧任务', project: '项目', workspaceId: w1, status: 'failed'}),
  ];
  const view = viewOf(all, {});
  assert.deepEqual(view.parents, [
    {id: 'parent-1', label: '新主任务 · 项目', count: 1},
    {id: 'ungrouped', label: '未分组', count: 1},
  ]);
  const filtered = viewOf(all, {query: '旧任务', filter: 'running', selected: 'old-1'});
  assert.deepEqual(filtered.parents, view.parents);
  assert.deepEqual(filtered.rows, []);
  assert.equal(filtered.selected, '');
});

test('one host thread spans workspaces; optional workspace selection limits the rows',()=>{
  const first={parentId:'host-a',parentTitle:'同名会话'};
  const items=[
    job({...first,id:'a',workspaceId:'front',project:'前端'}),
    job({...first,id:'b',workspaceId:'back',project:'后端'}),
    job({...first,id:'c',workspaceId:'front',project:'前端',parentId:'host-b'})
  ];
  const all=viewOf(items,{parent:'host-a'});
  assert.equal(all.parents.length,2);
  assert.deepEqual(all.parents[0],{id:'host-a',label:'同名会话 · 2 个工作区',count:2});
  assert.deepEqual(all.rows.map(j=>j.id),['a','b']);
  assert.deepEqual(viewOf(items,{parent:'host-a',workspace:'front'}).rows.map(j=>j.id),['a']);
});
