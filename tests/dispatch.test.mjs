import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync, spawn, execFileSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';

const script = name => fileURLToPath(new URL(name,import.meta.url));
const cli = script('../scripts/dispatch.mjs');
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
    DISPATCHER_HOME:join(base,'state'), GH_TOKEN:'fixture_value'};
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
  assert.equal(call('status','r').answer,undefined);
  assert.deepEqual(call('result','r'),r);
  call('run','r',task('duplicate'),false);
  call('run','../x',task('invalid'),false);
});
test('isolated worktree and exact-session resume', t=>{
  const {call,task,workspace}=fixture(t);
  const r=call('run','w',task('edit: 测试',{role:'implement',scope:['a.txt']}));
  assert.deepEqual(r.files,['a.txt']);
  const next=call('resume','w','edit: 继续');
  assert.equal(next.attempt,2);
  assert.equal(next.session,r.session);
  assert.equal(readFileSync(join(r.cwd,'a.txt'),'utf8'),'second');
  assert.equal(readFileSync(join(workspace,'a.txt'),'utf8'),'original');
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
  assert.match(call('run','dirty',task('edit:',{role:'test',scope:['a.txt']}),false).error,/Dirty/);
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
  for(let i=0;i<100&&!existsSync(file);i++) await delay(40);
  assert.equal(call('status','live').status,'running');
  call('resume','live','collision',false);
  call('cancel','live');
  assert.equal(await exited,1);
  assert.equal(call('status','live').status,'cancelled');
});
