import test from 'node:test';
import {defaultApproval} from '../skills/dsh-dispatcher/scripts/dsh.mjs';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync, spawn, execFileSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';

const script = name => fileURLToPath(new URL(name,import.meta.url));
const cli = script('../skills/dsh-dispatcher/scripts/dispatch.mjs');
function fixture(t) {
  const base = mkdtempSync(join(tmpdir(),'dispatcher-'));
  t.after(()=>rmSync(base,{recursive:true,force:true}));
  const workspace = join(base,'示例 repo');
  const git = (...a) => execFileSync('git',a,{cwd:base,stdio:'pipe'});
  git('init','-q',workspace);
  writeFileSync(join(workspace,'a.txt'),'original');
  git('-C',workspace,'add','a.txt');
  git('-C',workspace,'-c','user.name=Fixture','-c','user.email=example@example.invalid','commit','-qm','fixture');
  const env = {...process.env, DSH_CLI:script('worker.mjs'), DSH_DESKTOP_EXE:'',
    CODEX_HOME:join(base,'codex'),DISPATCHER_HOME:join(base,'state'), GH_TOKEN:'fixture_value',
    PGPASSWORD:'fixture',DATABASE_URL:'fixture',HF_TOKEN:'fixture',OTHER_PRIVATE_VALUE:'fixture'};
  delete env.CODEX_THREAD_ID;
  delete env.DISPATCHER_THREAD_ID;
  delete env.DISPATCHER_THREAD_TITLE;
  const task = (task,extra) => JSON.stringify({workspace,role:'investigate',task,...extra});
  function call(op,id,input='',ok=true) {
    const r = spawnSync(process.execPath,[cli,op,...(id?[id]:[])],{env,input,encoding:'utf8',timeout:12000});
    assert.equal(r.status,ok?0:1,r.stdout+r.stderr);
    return JSON.parse(r.stdout);
  }
  function review(id,attempt=1,verdict='accept'){
    return JSON.parse(execFileSync(process.execPath,[cli,'review',id,verdict,'--attempt',String(attempt)],{env,encoding:'utf8'}));
  }
  return {call,task,workspace,env,review};
}
test('configure previews and merges both levels, preserves existing Auto, BOM and CRLF',t=>{
  const {workspace,env,call,task,review}=fixture(t);
  const configure=(obj,apply=false,ok=true)=>{
    const r=spawnSync(process.execPath,[cli,'configure',...(apply?['--apply']:[])],
      {cwd:workspace,env,input:JSON.stringify(obj),encoding:'utf8'});
    assert.equal(r.status,ok?0:1,r.stdout+r.stderr);
    return JSON.parse(r.stdout);
  };
  const file=join(workspace,'AGENT.md');
  const prior='\uFEFF# 我的项目\r\n## 开发任务委派\r\n原有约定\r\n';
  writeFileSync(file,prior);
  const options={global:{model:'deepseek-v4-pro',reasoningEffort:'high',workMode:'worktree',approval:'tiered'},
    project:{workMode:'direct',approval:'strict'}};
  const preview=configure(options);
  assert.equal(preview.project.changed,true);
  assert.match(preview.project.preview,/"approval":"strict"/);
  assert.doesNotMatch(preview.project.preview,/原有约定/);
  assert.equal(existsSync(preview.global.file),false);
  assert.equal(readFileSync(file,'utf8'),prior);
  configure({global:options.global,project:{model:'a\n- insert:'}},true,false);
  assert.equal(existsSync(preview.global.file),false);
  configure(options,true);
  const managed=readFileSync(file,'utf8');
  assert.ok(managed.startsWith(prior));
  assert.equal(managed.split('## 开发任务委派').length,2);
  assert.doesNotMatch(managed,/(?<!\r)\n/);
  assert.match(readFileSync(preview.global.file,'utf8'),/## 开发任务委派/);
  assert.equal(configure(options,true).project.changed,false);
  const write={role:'implement',scope:['a.txt']};
  const p=call('plan',null,task('edit:',write));
  assert.equal(p.model,'deepseek-v4-pro');
  assert.equal(p.reasoningEffort,'high');
  assert.equal(p.approval,'strict');
  assert.equal(p.workMode,'direct');
  const r=call('run','custom',task('edit: model-check',write));
  assert.equal(r.preset,'v4-pro-high');
  configure({project:{approval:null,model:'deepseek-flash',reasoningEffort:'max'}},true);
  assert.equal(call('plan',null,task('edit:',write)).approval,'tiered');
  assert.equal(call('plan',null,task('read')).approval,'strict');
  review('custom');
  assert.equal(call('resume','custom','edit: model-check').preset,r.preset);
  const override=call('run','override',task('model-check',{approval:'tiered',model:'deepseek-v4-pro',reasoningEffort:'high'}));
  assert.equal(override.approval,'tiered');
  writeFileSync(file,managed+managed);
  configure(options,true,false);
  assert.equal(readFileSync(file,'utf8'),managed+managed);
  call('plan',null,task('read'),false);
});

test('project-only setup creates plural instructions, preserves other content and rejects damaged settings',t=>{
  const {workspace,env,call,task}=fixture(t);
  const setup=options=>execFileSync(process.execPath,[cli,'configure','--apply'],{env,cwd:workspace,
    input:JSON.stringify({project:options})});
  setup({approval:'supervised',reasoningEffort:'high'});
  const file=join(workspace,'AGENTS.md');
  assert.equal(existsSync(join(env.CODEX_HOME,'AGENTS.md')),false);
  writeFileSync(file,readFileSync(file,'utf8')+'\n## Local notes\nkeep\n');
  setup({model:'deepseek-v4-pro'});
  const text=readFileSync(file,'utf8');
  assert.ok(text.endsWith('## Local notes\nkeep\n'));
  const spec=task('edit:',{role:'implement',scope:['a.txt']});
  const p=call('plan',null,spec);
  assert.equal(p.approval,'supervised');
  assert.equal(p.reasoningEffort,'high');
  assert.equal(p.model,'deepseek-v4-pro');
  assert.equal(call('plan',null,task('read',{reasoningEffort:'invalid value'}),false).errorCode,'INVALID_REQUEST');
  writeFileSync(file,text.replace('supervised','invalid'));
  assert.match(call('plan',null,spec,false).error,/Invalid dispatcher settings/);
});

test('auto routes serial, parallel, high-isolation and dirty tasks without overriding explicit preferences',t=>{
  const {call,task,workspace,env}=fixture(t);
  const write={role:'implement',scope:['a.txt']};
  const plan=(extra={},ok=true)=>call('plan',null,task('edit:',{...write,...extra}),ok);
  assert.equal(plan().requestedWorkMode,'auto');
  assert.equal(plan().workMode,'direct');
  assert.equal(plan({parallel:true}).workMode,'worktree');
  for(const workflow of ['refactor','experiment','prototype'])
    assert.equal(plan({workflow}).workMode,'worktree');
  assert.equal(plan({workflow:'refactor',workMode:'direct'}).workMode,'direct');
  assert.equal(plan({role:'investigate',workMode:'auto',parallel:true}).workMode,'direct');
  assert.match(plan({parallel:'yes'},false).error,/boolean/);
  assert.match(plan({parallel:true,workMode:'direct'},false).error,/Parallel/);
  execFileSync(process.execPath,[cli,'configure','--apply'],{env,cwd:workspace,
    input:JSON.stringify({global:{workMode:'auto'}})});
  assert.equal(plan({parallel:true}).workModeReason,'parallel');
  writeFileSync(join(workspace,'draft.txt'),'user draft');
  assert.equal(plan({workflow:'refactor'}).workModeReason,'local_changes');
  assert.match(plan({parallel:true},false).error,/clean HEAD/);
  assert.equal(readFileSync(join(workspace,'draft.txt'),'utf8'),'user draft');
});

test('auto checks integration on acceptance and after a later main commit',t=>{
  const {call,task,workspace,env,review}=fixture(t);
  const git=(...args)=>execFileSync('git',args,{cwd:workspace,encoding:'utf8'}).trim();
  git('branch','-M','main');
  const run=id=>call('run',id,task('edit:',{role:'implement',scope:['a.txt'],parallel:true}));
  const now=run('early'),later=run('late');
  const sweep=cwd=>JSON.parse(execFileSync(process.execPath,[cli,'worktrees','--auto'],{cwd,env}));
  writeFileSync(join(workspace,'a.txt'),'first');
  assert.equal(review('late').treeState,'changes');
  assert.deepEqual(sweep(workspace),[]);
  git('add','a.txt');
  git('-c','user.name=Fixture','-c','user.email=example@example.invalid','commit','-qm','integrate');
  const commit=git('rev-parse','HEAD');
  assert.equal(review('early').treeCommit,commit);
  assert(!existsSync(now.cwd));
  assert.deepEqual(sweep(env.DISPATCHER_HOME),[]);
  assert(existsSync(later.cwd));
  assert.deepEqual(sweep(workspace),[{id:'late',state:'removed'}]);
  assert(!existsSync(later.cwd));
  assert.deepEqual(sweep(workspace),[]);
  const rows=call('worktrees');
  assert.equal(rows.length,2);
  assert(rows.every(r=>r.state==='removed'&&r.commit===commit&&r.bytes>0&&!r.key));
});

test('auto removes only clean accepted worktrees and keeps review evidence',t=>{
  const {call,task,env,review}=fixture(t);
  const run=(id,extra={})=>call('run',id,task('edit: noop',{role:'implement',scope:['a.txt'],parallel:true,...extra}));
  const reclaim=(id,apply=false)=>JSON.parse(execFileSync(process.execPath,[cli,'reclaim',id,...(apply?['--apply']:[])],{env}));
  const clean=run('clean');
  assert.equal(clean.workMode,'worktree');
  assert.equal(clean.requestedWorkMode,'auto');
  assert.equal(reclaim('clean',true).treeState,'ineligible');
  assert.ok(existsSync(clean.cwd));
  assert.equal(review('clean').treeState,'removed');
  assert.equal(existsSync(clean.cwd),false);
  assert.equal(review('clean').treeState,'removed');
  assert.equal(call('result','clean').reviewHistory.length,1);
  assert.ok(existsSync(join(env.DISPATCHER_HOME,'tasks','clean','request-1.json')));
  assert.match(call('resume','clean','edit:',false).error,/new task/);
  const keep=run('explicit',{workMode:'worktree'});
  assert.equal(review('explicit').treeState,undefined);
  assert.equal(reclaim('explicit').treeState,'ready');
  assert.ok(existsSync(keep.cwd));
  assert.equal(reclaim('explicit',true).treeState,'removed');
  const ignored=run('ignored');
  const exclude=execFileSync('git',['rev-parse','--path-format=absolute','--git-path','info/exclude'],{cwd:ignored.cwd,encoding:'utf8'}).trim();
  writeFileSync(exclude,'local.tmp\n');
  writeFileSync(join(ignored.cwd,'local.tmp'),'keep');
  assert.equal(review('ignored').treeState,'changes');
  assert.equal(readFileSync(join(ignored.cwd,'local.tmp'),'utf8'),'keep');
  const changed=call('run','changed',task('edit:',{role:'implement',scope:['a.txt'],workflow:'refactor'}));
  assert.equal(review('changed').treeState,'changes');
  assert.equal(readFileSync(join(changed.cwd,'a.txt'),'utf8'),'first');
  const resumed=call('resume','changed','edit:');
  assert.equal(resumed.workMode,'worktree');
  assert.equal(resumed.treeState,undefined);
  assert.equal(resumed.cwd,changed.cwd);
});

test('auto refuses to reclaim locked worktrees and hidden local edits',t=>{
  const {call,task,review,workspace}=fixture(t);
  const run=id=>call('run',id,task('edit: noop',{role:'implement',workflow:'experiment',scope:['a.txt']}));
  const locked=run('locked-tree');
  execFileSync('git',['worktree','lock',locked.cwd],{cwd:workspace});
  assert.equal(review('locked-tree').treeState,'busy');
  assert.ok(existsSync(locked.cwd));
  const hidden=run('hidden-edit');
  execFileSync('git',['update-index','--assume-unchanged','a.txt'],{cwd:hidden.cwd});
  writeFileSync(join(hidden.cwd,'a.txt'),'user edit');
  assert.equal(review('hidden-edit').treeState,'special_index');
  assert.equal(readFileSync(join(hidden.cwd,'a.txt'),'utf8'),'user edit');
  const rework=run('rework');
  review('rework',1,'revise');
  assert.ok(existsSync(rework.cwd));
  assert.equal(call('resume','rework','edit: noop').roundKind,'rework');
  assert.equal(review('rework',2).treeState,'removed');
});

test('global worktree defaults affect only new writable tasks',t=>{
  const {workspace,env,call,task}=fixture(t);
  execFileSync(process.execPath,[cli,'configure','--apply'],{env,cwd:workspace,
    input:JSON.stringify({global:{workMode:'worktree',approval:'strict'}})});
  assert.equal(existsSync(join(workspace,'AGENTS.md')),false);
  assert.equal(call('plan',null,task('read')).workMode,'direct');
  const r=call('run','isolated-default',task('edit:',{role:'implement',scope:['a.txt']}));
  assert.equal(r.workMode,'worktree');
  assert.equal(readFileSync(join(workspace,'a.txt'),'utf8'),'original');
});

test('doctor, read-only, metadata, redaction and duplicate ids', t=>{
  const {call,task} = fixture(t);
  assert.equal(call('doctor').headless,true);
  const r = call('run','r',task('调查'));
  assert.equal(r.status,'reported');
  assert.equal(r.answer,'OK token=[REDACTED]');
  assert.equal(call('status')[0].tools,1);
  assert.equal(r.tokens,34);
  assert.equal(r.events[0].detail,'a.txt');
  assert.equal(r.events[0].status,'completed');
  assert(!JSON.stringify(r).includes('private intermediate'));
  assert.equal(call('status','r').answer,undefined);
  assert.deepEqual(call('result','r'),r);
  call('run','r',task('duplicate'),false);
  call('run','../x',task('invalid'),false);
});
test('generic lead-agent prompt, model preset and isolated process records',t=>{
  const {call,task,env,review}=fixture(t);
  const r=call('run','prompt',task('调查'));
  assert.equal(r.status,'reported');
  assert.equal(r.answer,'OK token=[REDACTED]');
  assert.equal(r.preset,'flash-max');
  const dir=join(env.DISPATCHER_HOME,'tasks','prompt');
  const transcript=n=>JSON.parse(readFileSync(join(dir,'activity-'+n+'.json'),'utf8'));
  assert.deepEqual(transcript(1).blocks.map(b=>b.text),['fixture block password=[REDACTED]','checking fixture']);
  assert(!JSON.stringify(r).includes('fixture block'));
  assert(!JSON.stringify(call('status','prompt')).includes('checking fixture'));
  review('prompt');
  const next=call('resume','prompt','continue');
  assert.equal(next.activityVersion,r.activityVersion);
  assert.equal(transcript(2).blocks.length,2);
  env.DISPATCHER_ACTIVITY='off';
  review('prompt',2);
  const last=call('resume','prompt','stop recording');
  assert.equal(last.activityVersion,0);
  assert(!existsSync(join(dir,'activity-3.json')));
});
test('isolated worktree and exact-session resume', t=>{
  const {call,task,workspace,env}=fixture(t);
  const r=call('run','w',task('edit: 测试',{workMode:'worktree',role:'implement',scope:['a.txt']}));
  assert.equal(r.permission,'workspace-write');
  assert.equal(r.approval,'strict');
  assert.deepEqual(r.approvals,[]);
  assert.deepEqual(r.files,['a.txt']);
  const review=verdict=>JSON.parse(execFileSync(process.execPath,[cli,'review','w',verdict,'--attempt',verdict==='revise'?'1':'2'],{env,encoding:'utf8'}));
  assert.equal(review('revise').review,'revise');
  const next=call('resume','w','edit: 继续');
  assert.equal(next.attempt,2);
  assert.equal(next.review,undefined);
  assert.equal(next.events.length,1);
  assert.equal(next.tokens,34);
  assert.equal(next.usage.context,34);
  assert.equal(next.usage.input,30);
  assert.equal(next.usage.output,4);
  assert.equal(next.usage.cacheRead,18);
  assert.equal(next.usage.cacheInput,30);
  assert.equal(next.usage.timedOutput,4);
  assert(next.usage.elapsedMs > 0);
  assert.equal(review('accept').review,'accept');
  assert.equal(next.session,r.session);
  assert.equal(readFileSync(join(r.cwd,'a.txt'),'utf8'),'second');
  assert.equal(readFileSync(join(workspace,'a.txt'),'utf8'),'original');
});
test('project metadata leaves the actual execution workspace intact',t=>{
  const {call,task,workspace,env}=fixture(t);
  call('run','invalid',task('inspect',{projectRoot:'relative'}),false);
  const projectRoot=join(workspace,'..');
  const result=call('run','local',task('inspect',{projectRoot}));
  assert.equal(result.cwd,workspace);
  const metadata=join(env.DISPATCHER_HOME,'tasks','local','project.json');
  assert.equal(JSON.parse(readFileSync(metadata,'utf8')).root,projectRoot);
});
test('parent metadata is local to the task, stable on resume and assignable once to legacy jobs',t=>{
  const {call,task,workspace,env}=fixture(t);
  const parent={id:'feature-113',title:'主代理的功能需求'};
  const path=id=>join(env.DISPATCHER_HOME,'tasks',id,'parent.json');
  for (const bad of [null,{}, {...parent,id:'a/b'}, {...parent,title:'x\nx'}, {...parent,title:'password=fixture'},
    {...parent,title:'x'.repeat(71)},{...parent,extra:true}])
    assert.match(call('run','invalid',task('inspect',{parent:bad}),false).error,/Expected parent/);
  const result=call('run','child',task('inspect',{parent,projectRoot:workspace,approval:'strict'}));
  assert.equal(result.permission,'read-only');
  assert.equal(result.approval,'strict');
  assert.deepEqual(result.approvals,[]);
  assert.equal(result.cwd,workspace);
  assert(!JSON.stringify(result).includes(parent.title));
  assert.deepEqual(JSON.parse(readFileSync(path('child'),'utf8')),parent);
  execFileSync(process.execPath,[cli,'review','child','accept','--attempt','1'],{env});
  assert.equal(call('resume','child','inspect again').attempt,2);
  assert.deepEqual(JSON.parse(readFileSync(path('child'),'utf8')),parent);
  call('run','legacy',task('inspect'));
  assert(!existsSync(path('legacy')));
  assert.equal(call('group','legacy',JSON.stringify(parent)).grouped,true);
  call('group','legacy',JSON.stringify({...parent,id:'changed'}),false);
  assert.deepEqual(JSON.parse(readFileSync(path('legacy'),'utf8')),parent);
  call('group','missing',JSON.stringify(parent),false);
});
test('host thread overrides per-goal labels across workspaces and remains stable on rename and resume',async t=>{
  const {parentView}=await import('../skills/dsh-dispatcher/scripts/parent.mjs');
  const {call,task,workspace,env}=fixture(t);
  const lookup=id=>parentView(join(env.DISPATCHER_HOME,'tasks',id));
  const parent={id:'goal',title:'工作包'};
  call('run','old',task('inspect',{parent}));
  call('bind','old','',false);
  env.CODEX_HOME=workspace;
  env.CODEX_THREAD_ID='aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
  const index=join(workspace,'session_index.jsonl');
  const label=title=>writeFileSync(index,[
    JSON.stringify({id:env.CODEX_THREAD_ID,thread_name:'曾用名'}),
    JSON.stringify({id:env.CODEX_THREAD_ID,thread_name:title}),
    JSON.stringify({id:'other',thread_name:'另一个会话'}),'invalid'
  ].join('\n'));
  label('当前会话');
  call('run','one',task('inspect',{parent}));
  call('run','two',task('inspect',{projectRoot:tmpdir()}));
  const first=lookup('one');
  assert.equal(first.parentTitle,'当前会话');
  assert.deepEqual(lookup('two'),first);
  assert(!JSON.stringify(first).includes(env.CODEX_THREAD_ID));
  assert(!readFileSync(join(env.DISPATCHER_HOME,'tasks','one','thread.json'),'utf8').includes(env.CODEX_THREAD_ID));
  assert.equal(call('bind','old').bound,1);
  assert.deepEqual(lookup('old'),first);
  assert.equal(call('bind','old').bound,1);
  label('新会话标题');
  call('bind');
  assert.deepEqual(lookup('one'),{...first,parentTitle:'新会话标题'});
  assert.deepEqual(lookup('old'),lookup('two'));
  env.CODEX_THREAD_ID='ffffffff-bbbb-cccc-dddd-eeeeeeeeeeee';
  label('新会话标题');
  call('run','other',task('inspect'));
  assert.notEqual(lookup('other').parentId,first.parentId);
  call('bind','old','',false);
  execFileSync(process.execPath,[cli,'review','one','accept','--attempt','1'],{env});
  call('resume','one','inspect again');
  assert.equal(lookup('one').parentId,first.parentId);
  env.DISPATCHER_THREAD_ID='another-host/thread';
  env.DISPATCHER_THREAD_TITLE='非 Codex 主任务';
  call('run','foreign',task('inspect'));
  assert.equal(lookup('foreign').parentTitle,'非 Codex 主任务');
  assert.notEqual(lookup('foreign').parentId,lookup('other').parentId);
});
test('reject invalid scope, unexpected files, and dirty baseline',t=>{
  const {call,task,workspace}=fixture(t);
  const empty=join(workspace,'..','empty');
  execFileSync('git',['init','-q',empty]);
  assert.match(call('run','empty',task('edit:',{workspace:empty,role:'test',scope:['a.txt']}),false).error,/existing Git commit/);
  for (const scope of [[],['../a'],['.git'],['a/..'],['/a']]) call('run','bad',task('edit:',{role:'test',scope}),false);
  const r=call('run','outside',task('edit: escape',{role:'test',scope:['a.txt']}),false);
  assert.deepEqual(r.outside,['extra.txt']);
  writeFileSync(join(workspace,'untracked'),'x');
  assert.match(call('run','dirty',task('edit:',{workMode:'worktree',role:'test',scope:['a.txt']}),false).error,/Dirty/);
});
test('require successful process and matching completed stream',t=>{
  const {call,task}=fixture(t);
  for(const mode of ['missing','nonzero','aborted','mismatch','broken'])
    assert.equal(call('run',mode,task(mode),false).status,'failed');
  assert.equal(call('run','timeout',task('hang',{timeout:1}),false).status,'timeout');
});
test('cancel an active worker and reject concurrent resume',async t=>{
  const {env,task,call}=fixture(t);
  const p=spawn(process.execPath,[cli,'run','live'],{env,stdio:['pipe','ignore','ignore']});
  const exited=new Promise(resolve=>p.once('close',resolve));
  p.stdin.end(task('hang'));
  const file=join(env.DISPATCHER_HOME,'tasks','live','state.json');
  for(let i=0;i<100;i++) {
    if (existsSync(file) && JSON.parse(readFileSync(file,'utf8')).tokens===34) break;
    if (p.exitCode!==null) break;
    await delay(40);
  }
  const active=call('status','live');
  assert.equal(active.status,'running',active.error);
  assert.equal(active.tokens,34);
  assert.match(call('resume','live','collision',false).error,/EEXIST/);
  call('cancel','live');
  assert.equal(await exited,1);
  assert.equal(call('status','live').status,'cancelled');
});
test('dialogue requests are stored per round without prompts or secrets',t=>{
  const {call,task,env}=fixture(t);
  const first=[
    'first body password=round-one-secret',
    'Authorization: Bearer header-secret',
    'https://alice:urlsecret@example.com/path',
    'C:\\Users\\Alice\\project',
    '/home/bob/project',
    '-----BEGIN RSA PRIVATE KEY-----',
    'pem-secret-body',
    '-----END RSA PRIVATE KEY-----',
    'ok 1 - keeps report'
  ].join('\n');
  const r=call('run','dialogue-rounds',task(first));
  assert.equal(r.status,'reported');
  const dir=join(env.DISPATCHER_HOME,'tasks','dialogue-rounds');
  const req1=JSON.parse(readFileSync(join(dir,'request-1.json'),'utf8'));
  assert.deepEqual(req1,{text:[
    'first body password=[REDACTED]',
    'Authorization: [REDACTED]',
    'https://[REDACTED]@example.com/path',
    '~\\project',
    '~/project',
    '[REDACTED]',
    'ok 1 - keeps report'
  ].join('\n'),truncated:false});
  const raw1=readFileSync(join(dir,'request-1.json'),'utf8');
  for(const secret of ['round-one-secret','header-secret','urlsecret','alice','Alice','bob',
    'pem-secret-body','You are a DSH worker','supervised by the lead agent',
    'Assignment from the lead agent','private intermediate'])
    assert(!raw1.includes(secret),secret);
  execFileSync(process.execPath,[cli,'review','dialogue-rounds','accept','--attempt','1'],{env});
  call('resume','dialogue-rounds','second feedback token=round-two-secret\nline two');
  const req2=JSON.parse(readFileSync(join(dir,'request-2.json'),'utf8'));
  assert.deepEqual(req2,{text:'second feedback token=[REDACTED]\nline two',truncated:false});
  const raw2=readFileSync(join(dir,'request-2.json'),'utf8');
  assert(!raw2.includes('round-two-secret'));
  assert(!raw2.includes('first body'));
  assert.equal(existsSync(join(dir,'request-3.json')),false);
  const status=call('status','dialogue-rounds');
  for(const key of ['request','reply','requestTruncated','replyTruncated','dialogue'])
    assert.equal(status[key],undefined,key);
  for(const row of call('status')){
    for(const key of ['request','reply','dialogue']) assert.equal(row[key],undefined,key);
  }
  assert.equal(call('result','dialogue-rounds').request,undefined);
});
test('dialogue requests truncate at 32000 characters',t=>{
  const {call,task,env}=fixture(t);
  const r=call('run','long-dialogue',task('report line\n'+'x'.repeat(40000)));
  assert.equal(r.status,'reported');
  const req=JSON.parse(readFileSync(join(env.DISPATCHER_HOME,'tasks','long-dialogue','request-1.json'),'utf8'));
  assert.equal(req.text.length,32000);
  assert.equal(req.truncated,true);
  assert.match(req.text,/^report line\n/);
});
test('tiered IPC starts before assignment, preserves sandbox and resets on resume', t=>{
  const {call,task,workspace,env}=fixture(t);
  call('run','bad-mode',task('test',{approval:'full'}),false);
  const result=call('run','tier',task('test',{approval:'tiered'}));
  assert.equal(result.reviewTokens,300);
  assert.equal(result.approvals[0].by,'auto');
  assert.equal(result.approvals[0].outcome,'allowed');
  execFileSync(process.execPath,[cli,'review','tier','accept','--attempt','1'],{env});
  const again=call('resume','tier','medium');
  assert.equal(again.approvals[0].risk,'medium');
  assert.equal(again.approvals[0].by,'auto');
  assert.equal(again.approvals[0].outcome,'allowed');
  assert.deepEqual(call('pending','tier'),[]);
  assert.equal(again.approval,'tiered');
  assert.equal(again.approvalVersion,3);
  assert.equal(again.reviewTokens,300);
  assert.equal(again.approvals.length,1);
  assert.notEqual(again.approvals[0].id,result.approvals[0].id);
  writeFileSync(join(workspace,'no-plugin.fixture'),'');
  const fail=call('run','missing-plugin',task('test',{approval:'tiered'}),false);
  assert.match(fail.error,/No assignment sent/);
});

test('live CLI holds the same invocation across lead and user decisions',async t=>{
  const {call,task,env}=fixture(t);
  const child=spawn(process.execPath,[cli,'run','live'],{env,windowsHide:true});
  t.after(()=>{if(child.exitCode===null)child.kill()});
  const done=new Promise(resolve=>child.once('close',resolve));
  child.stdin.end(task('manual',{approval:'tiered',timeout:15}));
  const state=join(env.DISPATCHER_HOME,'tasks','live','state.json');
  async function pending(stage){
    for(let n=0;n<100;n++){
      if(existsSync(state) && JSON.parse(readFileSync(state,'utf8')).approvals?.[0]?.stage===stage)
        return call('pending','live')[0];
      await delay(50);
    }
    assert.fail('not pending: '+stage);
  }
  const req=await pending('lead');
  assert.equal(JSON.parse(req.action).file_path,'mock.txt');
  assert.equal(req.native,true);
  assert.equal(req.target,'workspace-write');
  assert.equal(req.risk,'medium');
  assert(!JSON.stringify(call('status','live')).includes('mock.txt'));
  const decide=v=>spawnSync(process.execPath,[cli,'decide','live',req.id,v],{env,encoding:'utf8'}).status;
  assert.equal(decide('user-allow'),1);
  assert.equal(decide('escalate'),0);
  assert.equal((await pending('user')).id,req.id);
  assert.equal(decide('allow'),1);
  assert.equal(decide('user-allow'),0);
  assert.equal(await done,0);
  assert.equal(decide('user-allow'),1);
  const job=call('result','live');
  assert.equal(job.approvals[0].by,'user');
  assert.equal(job.tools,1);
  assert.deepEqual(call('pending','live'),[]);
});


test('desktop defaults to tiered and unversioned jobs resume without gaining native escalation',t=>{
  assert.equal(defaultApproval({source:'desktop'}),'tiered');
  assert.equal(defaultApproval({source:'cli'}),'strict');
  const {call,task,env}=fixture(t);
  const first=call('run','prior',task('test',{approval:'tiered'}));
  assert.equal(first.approvalVersion,3);
  const file=join(env.DISPATCHER_HOME,'tasks','prior','state.json');
  delete first.approvalVersion;
  writeFileSync(file,JSON.stringify(first));
  execFileSync(process.execPath,[cli,'review','prior','accept','--attempt','1'],{env});
  const old=call('resume','prior','test');
  assert.equal(old.approvalVersion,undefined);
  assert.equal(old.approval,'tiered');
  assert.equal(old.approvals[0].tool,'read');
  assert.equal(old.approvals[0].target,undefined);
  writeFileSync(join(first.repo,'bad-mode.fixture'),'');
  const fail=call('run','bad-bridge',task('test',{approval:'tiered'}),false);
  assert.equal(fail.status,'failed');
  assert.equal(fail.tools,0);
  assert.equal(fail.session,undefined);
});

test('post-run inspection retains timeout and cancel events with out-of-scope files', async t=>{
  const {call,task}=fixture(t);
  for(const stop of ['cancelled','timeout']){
    const spec=task('early-write hang edit:',{workMode:'worktree',role:'test',scope:['a.txt'],timeout:stop==='timeout'?2:15});
    call('start',stop,spec);
    if(stop==='cancelled'){
      const {cwd}=call('status',stop);
      for(let i=0;i<100&&!existsSync(join(cwd,'extra.txt'));i++)await delay(30);
      call('cancel',stop);
    }
    assert.equal(call('wait',stop).events[0].type,stop);
    const result=call('result',stop);
    assert.deepEqual(result.outside,['extra.txt']);
    assert.match(result.error,/Out-of-scope/);
  }
});

test('direct default preserves staged and untracked changes and guards resume',t=>{
  const {call,task,workspace,env}=fixture(t);
  writeFileSync(join(workspace,'b.txt'),'staged');
  execFileSync('git',['add','b.txt'],{cwd:workspace});
  writeFileSync(join(workspace,'c.txt'),'untracked');
  const options={role:'implement',scope:['a.txt']};
  const r=call('run','direct',task('edit:',options));
  assert.equal(r.cwd,workspace);
  assert.equal(r.workMode,'direct');
  assert.deepEqual(r.files,['a.txt']);
  const dir=join(env.DISPATCHER_HOME,'tasks','direct');
  assert(!existsSync(join(dir,'tree')));
  const preview=readFileSync(join(dir,'preview-1.json'),'utf8');
  assert.match(preview,/\+first/);
  assert.doesNotMatch(preview,/b.txt|c.txt/);
  execFileSync(process.execPath,[cli,'review','direct','accept','--attempt','1'],{env});
  assert.equal(call('resume','direct','edit:').cwd,workspace);
  assert.equal(readFileSync(join(workspace,'a.txt'),'utf8'),'second');
  assert.equal(readFileSync(join(workspace,'c.txt'),'utf8'),'untracked');
  assert.equal(readFileSync(join(dir,'preview-1.json'),'utf8'),preview);
  writeFileSync(join(workspace,'a.txt'),'manual');
  assert.match(call('resume','direct','edit:',false).error,/changed since/);
  assert.equal(readFileSync(join(workspace,'a.txt'),'utf8'),'manual');
  call('run','invalid',task('edit:',{...options,workMode:'other'}),false);
  call('run','invalid2',task('read',{workMode:'worktree'}),false);
});

test('direct edit of an existing change hides prior content and detects an index change before resume',t=>{
  const {call,task,workspace,env}=fixture(t);
  writeFileSync(join(workspace,'a.txt'),'draft');
  const spec=task('edit:',{role:'implement',scope:['a.txt']});
  const {baseline,overlap,ready}=call('plan',null,spec);
  assert.deepEqual(overlap,['a.txt']);
  assert.equal(ready,false);
  assert.equal(call('run','draft',spec,false).errorCode,'WORKSPACE_CONFLICT');
  const r=call('run','draft',JSON.stringify({...JSON.parse(spec),baseline}));
  assert.deepEqual(r.files,['a.txt']);
  const saved=readFileSync(join(env.DISPATCHER_HOME,'tasks','draft','preview-1.json'),'utf8');
  assert.match(saved,/已有改动/);
  assert.doesNotMatch(saved,/draft|original/);
  execFileSync('git',['add','a.txt'],{cwd:workspace});
  assert.match(call('resume','draft','edit:',false).error,/changed since/);
});

test('attempt-bound review, idempotence, corrections, dependencies and current thread',t=>{
  const {call,task,env}=fixture(t);
  env.DISPATCHER_THREAD_ID='fixture-current';
  const run=(args,input='',ok=true)=>{
    const result=spawnSync(process.execPath,[cli,...args],{env,input,encoding:'utf8'});
    assert.equal(result.status,ok?0:1,result.stdout);
    return JSON.parse(result.stdout);
  };
  call('run','alpha',task('read'));
  assert.match(call('resume','alpha','again',false).error,/Review/);
  assert.equal(run(['status','--current','--brief'])[0].id,'alpha');
  assert.equal(run(['status','alpha','--brief']).events,undefined);
  const batch=run(['events','--current']);
  assert.equal(batch.events[0].task,'alpha');
  assert.deepEqual(run(['pending','--current']),[]);
  env.DISPATCHER_THREAD_ID='other';
  assert.deepEqual(run(['status','--current']),[]);
  assert.equal(run(['wait','--current','--timeout','0']).reason,'settled');
  env.DISPATCHER_THREAD_ID='fixture-current';
  const next=task('read',{dependsOn:['alpha']});
  assert.equal(call('run','beta',next,false).errorCode,'DEPENDENCY_PENDING');
  const review=['review','alpha','revise','--attempt'];
  run([...review,'2'],'',false);
  run([...review,'1']);
  run([...review,'1']);
  assert.equal(call('result','alpha').reviewHistory.length,1);
  run(['review','alpha','accept','--attempt','1'],'',false);
  run(['review','alpha','accept','--attempt','1','--correct','--evidence'],JSON.stringify({reason:'checked',evidence:'token=fictional-value'}));
  const record=call('result','alpha');
  assert.equal(record.reviewHistory.length,2);
  assert.equal(record.reviewHistory[1].evidence,'token=[REDACTED]');
  assert.equal(call('run','beta',next).status,'reported');
  assert.equal(call('resume','alpha','read').roundKind,'continue');
  run([...review,'1'],'',false);
  run([...review,'2']);
  assert.equal(call('resume','alpha','read').roundKind,'rework');
});
test('failed review is explicit, evidence-bound, correctable and preserves the original execution',t=>{
  const {call,task,env}=fixture(t);
  env.DISPATCHER_THREAD_ID='review-failure';
  const job=call('run','outside',task('edit: escape',{role:'implement',scope:['a.txt']}),false);
  assert.equal(job.errorCode,'OUT_OF_SCOPE');
  const evidence={reason:'independent check',evidence:'verified token=fixture_value'};
  const review=(args,data,ok=false)=>{
    const result=spawnSync(process.execPath,[cli,'review','outside',...args],{env,input:JSON.stringify(data),encoding:'utf8'});
    assert.equal(result.status,ok?0:1,result.stdout);
    return JSON.parse(result.stdout);
  };
  const args=['accept','--attempt','1','--failed','--evidence'];
  review(['accept','--attempt','1','--evidence'],evidence);
  review(['accept','--attempt','2','--failed','--evidence'],evidence);
  review(args,{reason:'no proof'});
  review(args,{evidence:'no reason'});
  review(args.slice(0,-1),evidence);
  assert.equal(call('result','outside').review,undefined);
  call('archive','outside');
  review(args,evidence);
  call('restore','outside');
  assert.equal(review(args,evidence,true).review,'accept');
  review(args,evidence,true);
  const record=call('result','outside');
  for(const key of ['status','errorCode','error','outside','exitCode','audit','answer','finished'])
    assert.deepEqual(record[key],job[key]);
  assert.equal(record.reviewHistory.length,1);
  assert.equal(record.reviewHistory[0].status,'failed');
  assert.equal(record.reviewHistory[0].evidence,'verified token=[REDACTED]');
  const saved=JSON.parse(readFileSync(join(env.DISPATCHER_HOME,'tasks','outside','round-1.json')));
  assert.deepEqual(saved,record);
  assert.deepEqual(call('status','--current'),[]);
  assert.equal(call('resume','outside','again',false).errorCode,'WORKSPACE_CONFLICT');
  assert.equal(call('run','next',task('read',{dependsOn:['outside']}),false).errorCode,'DEPENDENCY_PENDING');
  const revise=['revise',...args.slice(1)];
  review(revise,evidence);
  review([...revise,'--correct'],evidence,true);
  assert.equal(call('status','--current')[0].review,'revise');
  assert.deepEqual(call('result','outside').reviewHistory.map(e=>e.verdict),['accept','revise']);
});

test('failed reviews require failed state and obey metadata retention',async()=>{
  const {recordReview}=await import('../skills/dsh-dispatcher/scripts/lifecycle.mjs');
  const args=['accept','--attempt','1','--failed','--evidence'];
  const input=()=>JSON.stringify({reason:'explanation',evidence:'checks'});
  for(const status of ['running','interrupted','reported','timeout','cancelled'])
    assert.throws(()=>recordReview({attempt:1,status},args,input));
  const j={status:'failed',attempt:1,retention:'metadata'};
  assert.equal(recordReview(j,args,input),true);
  assert.equal(j.reviewHistory[0].reason,undefined);
  assert.equal(j.reviewHistory[0].evidence,undefined);
  assert.equal(j.review,'accept');
});

test('metadata retention omits request, reply, activity and preview on disk',t=>{
  const {call,task,env}=fixture(t);
  const r=call('run','private',task('private fixture body',{retention:'metadata'}));
  assert.ok(r.answer);
  const dir=join(env.DISPATCHER_HOME,'tasks','private');
  assert(!existsSync(join(dir,'request-1.json')));
  assert(!existsSync(join(dir,'activity-1.json')));
  assert.equal(call('result','private').answer,undefined);
  assert(!readFileSync(join(dir,'round-1.json'),'utf8').includes('private fixture body'));
});
test('preflight catches stale baseline, protected backup provides relative preview and conflicts explain recovery',t=>{
  const {call,task,workspace,env}=fixture(t);
  const draft=join(workspace,'a.txt');
  const opts={role:'implement',scope:['a.txt']};
  writeFileSync(draft,'personal draft');
  const pre=()=>call('plan',null,task('edit:',opts));
  const a=pre();
  writeFileSync(draft,'newer draft contents');
  assert.equal(call('run','overlap',task('edit:',{...opts,baseline:a.baseline}),false).errorCode,'WORKSPACE_CONFLICT');
  const checked=pre();
  assert.equal(call('run','overlap',task('edit:',{...opts,baseline:checked.baseline,saveBaseline:true})).status,'reported');
  const dir=join(env.DISPATCHER_HOME,'tasks','overlap');
  assert.equal(JSON.parse(readFileSync(join(dir,'baseline-1.json')))[0].text,'newer draft contents');
  assert.match(readFileSync(join(dir,'preview-1.json'),'utf8'),/-newer draft contents/);
  assert.equal(call('run','exit',task('nonzero'),false).errorCode,'PROCESS_EXIT');
  assert.equal(call('run','outside',task('edit: escape',{...opts,baseline:pre().baseline}),false).errorCode,'OUT_OF_SCOPE');
  assert.equal(call('resume','outside','edit:',false).errorCode,'WORKSPACE_CONFLICT');
});

test('cleanup requires accepted archives and previews the exact list without deleting baselines or worktrees',t=>{
  const {call,task,env,review}=fixture(t);
  call('run','archive-test',task('read'));
  const dir=join(env.DISPATCHER_HOME,'tasks','archive-test');
  const request=join(dir,'request-1.json');
  assert.match(call('cleanup','archive-test','',false).error,/archived/);
  review('archive-test');
  assert.ok(call('archive','archive-test').archived);
  assert.match(call('resume','archive-test','read',false).error,/Restore/);
  const dry=call('cleanup','archive-test');
  assert.ok(dry.files.includes('request-1.json'));
  assert.ok(existsSync(request));
  writeFileSync(join(dir,'baseline-1.json'),'[]');
  execFileSync(process.execPath,[cli,'cleanup','archive-test','--apply'],{env});
  assert(!existsSync(request));
  assert.ok(existsSync(join(dir,'baseline-1.json')));
  assert.equal(call('restore','archive-test').archived,false);
  assert.equal(call('result','archive-test').review,'accept');
  call('run','isolated',task('edit:',{role:'implement',workMode:'worktree',scope:['a.txt']}));
  review('isolated');
  call('archive','isolated');
  const result=spawnSync(process.execPath,[cli,'cleanup','isolated','--worktree','--apply'],{env,encoding:'utf8'});
  assert.equal(result.status,1);
  assert.match(result.stdout,/clean original/);
  const tree=join(env.DISPATCHER_HOME,'tasks','isolated','tree');
  assert.equal(readFileSync(join(tree,'a.txt'),'utf8'),'first');
  writeFileSync(join(tree,'a.txt'),'original');
  const cleanupArgs=[cli,'cleanup','isolated','--worktree'];
  const preview=JSON.parse(execFileSync(process.execPath,cleanupArgs,{env}));
  assert.equal(preview.worktree,true);
  assert.ok(existsSync(tree));
  execFileSync(process.execPath,[...cleanupArgs,'--apply'],{env});
  assert.ok(!existsSync(tree));
  assert.equal(call('result','isolated').review,'accept');
  assert.equal(call('result','isolated').treeState,'removed');
});

test('new tiered tasks allow one reviewed full request, keep v3 on resume and emit soft alerts',t=>{
  const {call,task,review}=fixture(t);
  const j=call('run','full',task('full-test',{approval:'tiered',timeout:6,budget:{warnTools:1,warnTokens:10}}));
  assert.equal(j.approvalVersion,3);
  assert.equal(j.approvals.length,1);
  assert.equal(j.approvals[0].target,'danger-full-access');
  assert.equal(j.approvals[0].by,'auto');
  assert.equal(j.approvals[0].outcome,'allowed');
  assert.deepEqual(j.warnings,['warnTools','warnTokens']);
  assert.deepEqual(call('events','full').events.map(e=>e.type),['completed','budget_warning','budget_warning']);
  review('full');
  assert.equal(call('resume','full','medium full-test').approvalVersion,3);
});
