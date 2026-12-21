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
    DISPATCHER_HOME:join(base,'state'), GH_TOKEN:'fixture_value',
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
  return {call,task,workspace,env};
}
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
  const {call,task,env}=fixture(t);
  const r=call('run','prompt',task('调查'));
  assert.equal(r.status,'reported');
  assert.equal(r.answer,'OK token=[REDACTED]');
  assert.equal(r.preset,'flash-max');
  const dir=join(env.DISPATCHER_HOME,'tasks','prompt');
  const transcript=n=>JSON.parse(readFileSync(join(dir,'activity-'+n+'.json'),'utf8'));
  assert.deepEqual(transcript(1).blocks.map(b=>b.text),['fixture block password=[REDACTED]','checking fixture']);
  assert(!JSON.stringify(r).includes('fixture block'));
  assert(!JSON.stringify(call('status','prompt')).includes('checking fixture'));
  const next=call('resume','prompt','continue');
  assert.equal(next.activityVersion,r.activityVersion);
  assert.equal(transcript(2).blocks.length,2);
  env.DISPATCHER_ACTIVITY='off';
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
  const review=verdict=>JSON.parse(execFileSync(process.execPath,[cli,'review','w',verdict],{env,encoding:'utf8'}));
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
  const {call,task,workspace}=fixture(t);
  call('run','bad-mode',task('test',{approval:'full'}),false);
  const result=call('run','tier',task('test',{approval:'tiered'}));
  assert.equal(result.reviewTokens,300);
  assert.equal(result.approvals[0].by,'auto');
  assert.equal(result.approvals[0].outcome,'allowed');
  const again=call('resume','tier','medium');
  assert.equal(again.approvals[0].risk,'medium');
  assert.equal(again.approvals[0].by,'auto');
  assert.equal(again.approvals[0].outcome,'allowed');
  assert.deepEqual(call('pending','tier'),[]);
  assert.equal(again.approval,'tiered');
  assert.equal(again.approvalVersion,2);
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
  assert.equal(first.approvalVersion,2);
  const file=join(env.DISPATCHER_HOME,'tasks','prior','state.json');
  delete first.approvalVersion;
  writeFileSync(file,JSON.stringify(first));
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
  const r=call('run','draft',task('edit:',{role:'implement',scope:['a.txt']}));
  assert.deepEqual(r.files,['a.txt']);
  const saved=readFileSync(join(env.DISPATCHER_HOME,'tasks','draft','preview-1.json'),'utf8');
  assert.match(saved,/已有改动/);
  assert.doesNotMatch(saved,/draft|original/);
  execFileSync('git',['add','a.txt'],{cwd:workspace});
  assert.match(call('resume','draft','edit:',false).error,/changed since/);
});
