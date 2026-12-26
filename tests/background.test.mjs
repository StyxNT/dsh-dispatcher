import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync,execFileSync} from 'node:child_process';
import {readFileSync,mkdirSync,mkdtempSync,rmSync,writeFileSync,existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {setTimeout as delay} from 'node:timers/promises';
import {createApprovals} from '../skills/dsh-dispatcher/scripts/approvals.mjs';
import {observe} from '../skills/dsh-dispatcher/scripts/observe.mjs';

const cli=fileURLToPath(new URL('../skills/dsh-dispatcher/scripts/dispatch.mjs',import.meta.url));
function setup(t){
  const home=mkdtempSync(join(tmpdir(),'background-test-'));
  const workspace=join(home,'示例');
  mkdirSync(workspace);
  const env={...process.env,DISPATCHER_HOME:home,CODEX_HOME:join(home,"codex"),DSH_DESKTOP_EXE:'',
    DSH_CLI:fileURLToPath(new URL('worker.mjs',import.meta.url))};
  const jobs=new Set();
  const live=id=>existsSync(join(home,'tasks',id,'running.lock'));
  t.after(async()=>{
    for(const id of jobs)if(live(id))writeFileSync(join(home,'tasks',id,'cancel'),'cancel');
    for(let i=0;i<100 && [...jobs].some(live);i++)await delay(50);
    rmSync(home,{recursive:true,force:true,maxRetries:5});
  });
  function call(args,input='',success=true){
    const r=spawnSync(process.execPath,[cli,...args],{env,input,encoding:'utf8',timeout:12000});
    assert.equal(r.status,success?0:1,String(r.error??'')+r.stdout+r.stderr);
    return JSON.parse(r.stdout);
  }
  function start(id,task,options={},alias=false,ok=true){
    jobs.add(id);
    return call(alias?['run',id,'--background']:['start',id],
      JSON.stringify({workspace,role:'investigate',task,timeout:25,...options}),ok);
  }
  return {call,start,home,live,env};
}

test('independent work finishes while another task awaits a decision, then escalates and resumes',t=>{
  const {start,call,live}=setup(t);
  const a=start('a','manual',{approval:'tiered'});
  assert.equal(a.status,'running');
  assert.equal(a.attempt,1);
  assert.equal(a.approval,'tiered');
  assert.ok(a.pid>0);
  assert.equal(a.answer,undefined);
  const b=start('b','medium',{approval:'tiered'},true);
  assert.notEqual(a.pid,b.pid);
  assert.equal(call(['wait','b','--timeout','8']).events[0].type,'completed');
  const lead=call(['wait','a','--timeout','8']);
  assert.equal(lead.events[0].stage,'lead');
  assert.ok(live('a'));
  const group=['--any','b','a'];
  const batch=call(['events',...group]);
  assert.deepEqual(batch.events.map(e=>e.type),['approval_required','completed']);
  assert.deepEqual(batch.active,['a']);
  assert.doesNotMatch(JSON.stringify(batch),/mock.txt|file_path|private intermediate|fixture_value/);
  const request=lead.events[0].requestId;
  assert.equal(request,call(['pending','a'])[0].id);
  assert.equal(call(['events','--any','a','b','--cursor',batch.cursor]).reason,'idle');
  const idle=call(['wait',...group,'--cursor',batch.cursor,'--timeout','1']);
  assert.equal(idle.reason,'wait_timeout');
  assert.deepEqual(idle.events,[]);
  assert.equal(call(['status','a']).status,'running');
  call(['decide','a',request,'escalate']);
  const user=call(['wait',...group,'--cursor',idle.cursor,'--timeout','5']);
  assert.equal(user.events.length,1);
  assert.equal(user.events[0].stage,'user');
  assert.equal(user.events[0].requestId,request);
  call(['decide','a',request,'user-allow']);
  const done=call(['wait',...group,'--cursor',user.cursor,'--timeout','5']);
  assert.deepEqual(done.events,[{task:'a',attempt:1,type:'completed',status:'reported'}]);
  assert.equal(call(['result','a']).approvals[0].by,'user');
  assert.equal(call(['wait',...group,'--cursor',done.cursor]).reason,'settled');
  call(['review','a','accept','--attempt','1']);
  assert.equal(call(['resume','a','--background'],'medium').attempt,2);
  const next=call(['wait',...group,'--cursor',done.cursor,'--timeout','5']);
  assert.deepEqual(next.events,[{task:'a',attempt:2,type:'completed',status:'reported'}]);
});

test('leaving a wait does not cancel a worker, explicit cancellation and task timeout are distinct',t=>{
  const {start,call}=setup(t);
  start('slow','hang');
  assert.equal(call(['wait','slow','--timeout','0']).reason,'wait_timeout');
  start('short','hang',{timeout:1});
  const timeout=call(['wait','--any','slow','short','--timeout','6']);
  assert.equal(timeout.events[0].type,'timeout');
  assert.deepEqual(timeout.active,['slow']);
  call(['cancel','slow']);
  const cancelled=call(['wait','--any','slow','short','--cursor',timeout.cursor,'--timeout','6']);
  assert.equal(cancelled.events[0].type,'cancelled');
  assert.deepEqual(cancelled.active,[]);
});

test('invalid startup, duplicate ID, execution failure, missing task and dead dispatcher',t=>{
  const {start,call,home}=setup(t);
  assert.match(start('bad','x',{approval:'unknown'},false,false).error,/approval/);
  assert.ok(call(['resume','missing','--background'],'feedback',false).error);
  start('failure','nonzero');
  assert.equal(call(['wait','failure','--timeout','6']).events[0].type,'failed');
  assert.ok(start('failure','ignored',{},false,false).error);
  assert.match(call(['events','absent'],'',false).error,/not found/);
  const dir=join(home,'tasks','gone');
  mkdirSync(dir);
  writeFileSync(join(dir,'state.json'),JSON.stringify({id:'gone',attempt:1,status:'running',pid:2147483647}));
  assert.equal(call(['result','gone']).status,'interrupted');
  assert.equal(call(['wait','gone','--timeout','0']).events[0].type,'interrupted');
});

test('events reject unscoped, invalid or ambiguous arguments before reading any task',async()=>{
  const never=()=>assert.fail('unexpected read');
  for(const args of [[],['--any'],['..'],['NUL'],['a','b'],['--any','a','a'],
    ['a','--cursor','!'],['a','--cursor','e30'],['a','--timeout','-1'],['a','--timeout','3601'],
    ['--any',...Array.from({length:65},(_,i)=>String(i))]])
    await assert.rejects(observe('wait',args,tmpdir(),never),/Invalid|Supply/);
  await assert.rejects(observe('events',['a','--timeout','1'],tmpdir(),never),/Invalid/);
});

test('concurrent requests keep independent notices across unrelated journal updates',async t=>{
  const {home}=setup(t);
  const dir=join(home,'parallel');
  mkdirSync(dir);
  const job={id:'parallel',attempt:1,status:'running',approval:'tiered',started:new Date().toISOString(),
    historyVersion:0,timeout:180,approvals:[]};
  const broker=createApprovals({dir,job,cancelled:()=>false,publish(){},send(){}});
  function request(automatic){
    const id=crypto.randomUUID();
    broker.message({type:'start',tool:'read',id});
    broker.message({type:'verdict',id,hard:false,risk:'medium',decision:automatic?'allow':'deny',
      action:'{"file_path":"readme.txt"}'});
    return id;
  }
  const check=(...args)=>observe('events',[job.id,...args],home,()=>job);
  const first=request(false);
  const initial=await check();
  assert.deepEqual(initial.events.map(e=>e.requestId),[first]);
  request(true);
  assert.equal((await check('--cursor',initial.cursor)).reason,'idle');
  const second=request(false);
  const pending=join(dir,'pending-'+second+'.json');
  const snapshot=readFileSync(pending);
  writeFileSync(pending,'{');
  await assert.rejects(check('--cursor',initial.cursor),/Cannot read pending/);
  writeFileSync(pending,snapshot);
  const batch=await check('--cursor',initial.cursor);
  assert.deepEqual(batch.events.map(e=>e.requestId),[second]);
  assert.equal((await check()).events.length,2);
  broker.message({type:'withdraw',id:first});
  assert.equal((await check('--cursor',batch.cursor)).reason,'idle');
  broker.end();
  assert.equal((await check()).events.length,0);
});

test('native sandbox event escalates once and resume retains the sandbox but refreshes host metadata',t=>{
  const {call,start,home,env}=setup(t);
  assert.match(start('retired','invalid',{approval:'sandbox'},false,false).error,/retired/);
  // Seed a completed job from before retirement, then exercise real resume.
  const previous=join(home,'tasks','native');
  mkdirSync(previous,{recursive:true});
  const repo=join(home,'示例');
  writeFileSync(join(previous,'state.json'),JSON.stringify({id:'native',session:'session-test',status:'reported',
    repo,cwd:repo,attempt:1,approval:'sandbox',approvalVersion:2,role:'test',permission:'read-only',timeout:25}));

  const lead={agent:'codex',sandbox:'workspace-write',policy:'on-request',reviewer:'auto_review'};
  env.DISPATCHER_LEAD=JSON.stringify(lead);
  call(['review','native','accept','--attempt','1']);
  const receipt=call(['resume','native','--background'],'native-test');
  delete env.DISPATCHER_LEAD;
  assert.equal(receipt.permission,'read-only');
  const batch=call(['wait','native','--timeout','5']);
  const e=batch.events[0];
  assert.equal(e.type,'approval_required');
  assert.equal(e.stage,'lead');
  assert.equal(e.native,true);
  assert.equal(e.target,'workspace-write');
  assert(!('risk' in e));
  assert(!JSON.stringify(batch).includes('mock.txt'));
  const p=call(['pending','native'])[0];
  assert.equal(p.permission,'read-only');
  assert.equal(JSON.parse(p.action).file_path,'mock.txt');
  assert.equal(p.id,e.requestId);
  call(['decide','native',p.id,'escalate']);
  const user=call(['wait','native','--cursor',batch.cursor,'--timeout','5']);
  assert.equal(user.events[0].stage,'user');
  call(['decide','native',p.id,'allow'],'',false);
  call(['decide','native',p.id,'user-allow']);
  assert.equal(call(['wait','native','--cursor',user.cursor,'--timeout','5']).events[0].type,'completed');
  const first=call(['result','native']);
  assert.deepEqual(first.lead,lead);
  assert.equal(first.approvals[0].by,'user');
  assert.equal(first.reviewTokens,null);
  call(['review','native','accept','--attempt','2']);
  const resume=call(['resume','native','--background'],'native-test deny');
  assert.equal(resume.approval,'sandbox');
  const next=call(['wait','native','--timeout','5']).events[0];
  assert.notEqual(next.requestId,p.id);
  call(['decide','native',p.id,'allow'],'',false);
  call(['decide','native',next.requestId,'deny']);
  assert.equal(call(['wait','native','--timeout','5','--cursor',call(['events','native']).cursor]).active.length,0);
  const second=call(['result','native']);
  assert.equal(second.approvals[0].outcome,'rejected');
  assert.equal(second.lead,undefined);
});

test('invalid sandbox, timeout, host metadata and write without scope fail before startup',t=>{
  const {start}=setup(t);
  for(const spec of [{permission:'danger-full-access'},{permission:'workspace-write'},
      {approvalTimeout:301},{approvalTimeout:0},{lead:{agent:'unknown-host'}},{lead:{path:'private'}}])
    assert.ok(start('bad','never',spec,false,false).error);
});

test('graded high verdict is rejected automatically without any approval event',t=>{
  const {call,start}=setup(t);
  const job=start('graded-call','high',{approval:'graded'});
  assert.equal(job.approval,'graded');
  const first=call(['wait','graded-call','--timeout','6']);
  assert.deepEqual(first.events.map(e=>e.type),['completed']);
  assert.deepEqual(call(['pending','graded-call']),[]);
  const result=call(['result','graded-call']);
  assert.equal(result.approvals[0].risk,'high');
  assert.equal(result.approvals[0].by,'auto');
  assert.equal(result.approvals[0].outcome,'rejected');
});

test('overlapping writes to the same path stay in separate worktrees across resume',t=>{
  const {call,start,home}=setup(t);
  const repo=join(home,'示例');
  const git=(...args)=>execFileSync('git',args,{cwd:repo,stdio:'pipe'});
  git('init','-q');
  writeFileSync(join(repo,'a.txt'),'base');
  git('add','a.txt');
  git('-c','user.name=Fixture','-c','user.email=example@example.invalid','commit','-qm','base');
  const options={role:'implement',scope:['a.txt'],approval:'strict',workMode:'worktree'};
  start('slow','hang edit:',options);
  start('fast','edit:',options);
  assert.equal(call(['wait','fast','--timeout','8']).events[0].type,'completed');
  const slow=call(['status','slow']);
  const fast=call(['result','fast']);
  assert.equal(slow.status,'running');
  assert.notEqual(slow.cwd,fast.cwd);
  assert.equal(slow.base,fast.base);
  call(['review','fast','accept','--attempt','1']);
  call(['resume','fast','--background'],'edit:');
  assert.equal(call(['wait','fast','--timeout','8']).events[0].attempt,2);
  assert.equal(readFileSync(join(fast.cwd,'a.txt'),'utf8'),'second');
  assert.equal(readFileSync(join(slow.cwd,'a.txt'),'utf8'),'base');
  assert.equal(readFileSync(join(repo,'a.txt'),'utf8'),'base');
  call(['cancel','slow']);
  assert.equal(call(['wait','slow','--timeout','8']).events[0].type,'cancelled');
  assert.equal(call(['status','fast']).status,'reported');
});

test('direct writer excludes other direct jobs and releases on cancel',t=>{
  const {call,start,home}=setup(t);
  const cwd=join(home,'示例');
  execFileSync('git',['init','-q'],{cwd});
  execFileSync('git',['-c','user.name=Fixture','-c','user.email=example@example.invalid','commit','--allow-empty','-qm','base'],{cwd});
  const options={role:'implement',scope:['a.txt'],workMode:'direct'};
  assert.equal(start('slow','hang edit:',options).workMode,'direct');
  assert.match(start('conflict','edit:',options,false,false).error,/writer locked/);
  assert.equal(existsSync(join(home,'tasks','conflict')),false);
  const isolated=start('auto-concurrent','edit:',{...options,workMode:'auto'});
  assert.equal(isolated.workMode,'worktree');
  assert.equal(isolated.workModeReason,'direct_writer');
  assert.equal(call(['wait','auto-concurrent','--timeout','8']).events[0].type,'completed');
  call(['cancel','slow']);
  assert.equal(call(['wait','slow','--timeout','8']).events[0].type,'cancelled');
  start('next','edit:',options);
  assert.equal(call(['wait','next','--timeout','8']).events[0].type,'completed');
});
