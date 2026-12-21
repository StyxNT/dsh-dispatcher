import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { reviewable, approvalsCommand, createApprovals } from '../skills/dsh-dispatcher/scripts/approvals.mjs';

function fixture(t,approval='tiered') {
  const dir = mkdtempSync(join(tmpdir(),'approval-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const sent = [];
  let now = Date.now(), stopped = false;
  const job = {attempt:1,status:'running',approval,approvals:[],started:new Date(now).toISOString(),timeout:600};
  const broker = createApprovals({dir,job,now:()=>now,cancelled:()=>stopped,
    publish:()=>assert(!JSON.stringify(job).includes('example.txt')),send:m=>sent.push(m)});
  function start(risk='medium',action='{"file_path":"example.txt"}',hard=false,decision=risk==='low'?'allow':'deny') {
    const id = randomUUID();
    broker.message({type:'start',id,tool:'read'});
    broker.message({type:'verdict',id,risk,action,hard,decision});
    return id;
  }
  return {dir,job,sent,start,...broker,cli:(...args)=>approvalsCommand(dir,job,args),
    expire:()=>{ now+=300001; },cancel:()=>{ stopped=true; }};
}

test('tiered auto, hard stops and malformed reviews never create manual overrides',t=>{
  const q=fixture(t);
  q.start('low');
  q.start('high');
  q.start('low',undefined,true);
  q.start('unknown');
  q.start('medium','{"password":"fictional"}');
  q.start('medium','x'.repeat(4097));
  assert.deepEqual(q.sent.map(x=>x.allow),[true,false,false,false,false,false]);
  assert.deepEqual(q.cli(),[]);
  assert.deepEqual(readdirSync(q.dir),['approval-history-1.jsonl']);
  assert.throws(()=>q.message({type:'verdict',id:q.sent[0].id,risk:'low',hard:false}));
});

test('one-shot decisions cannot cross calls, users or stages',t=>{
  const q=fixture(t);
  const id=q.start(), other=q.start();
  assert.equal(q.sent.length,0);
  assert.equal(q.cli()[0].action,'{"file_path":"example.txt"}');
  assert.throws(()=>q.cli(id,'user-allow'));
  q.cli(id,'escalate');
  assert.throws(()=>q.cli(id,'allow'));
  q.cli(other,'deny');
  q.poll();
  assert.deepEqual(q.sent,[{type:'decision',id:other,allow:false}]);
  assert.equal(q.cli()[0].stage,'user');
  assert.throws(()=>q.cli(id,'allow'));
  assert.throws(()=>q.cli(other,'allow'));
  q.cli(id,'user-allow');
  q.poll();
  assert.equal(q.sent[1].allow,true);
  assert.equal(q.job.approvals[0].by,'user');
  assert.deepEqual(readdirSync(q.dir),['approval-history-1.jsonl']);
  assert.throws(()=>q.cli(id,'user-allow'));
});

test('supervised requires a decision even after low risk, including user rejection',t=>{
  const q=fixture(t,'supervised');
  const id=q.start('low'), other=q.start('low');
  q.cli(id,'allow');
  q.cli(other,'escalate');
  q.poll();
  q.cli(other,'user-deny');
  q.poll();
  assert.deepEqual(q.sent.map(x=>x.allow),[true,false]);
});

test('expired, withdrawn, changed and cancelled requests cannot be executed',t=>{
  const q=fixture(t);
  const id=q.start();
  q.cli(id,'allow');
  writeFileSync(join(q.dir,'pending-'+id+'.json'),'{}');
  q.poll();
  const withdrawn=q.start();
  q.message({type:'withdraw',id:withdrawn});
  assert.throws(()=>q.cli(withdrawn,'allow'));
  const late=q.start();
  q.cli(late,'allow');
  q.expire();
  q.poll();
  assert.equal(q.job.approvals.at(-1).outcome,'expired');
  q.cli(q.start(),'allow');
  q.cancel();
  q.poll();
  q.end();
  assert.ok(q.sent.every(x=>!x.allow));
  assert.deepEqual(readdirSync(q.dir),['approval-history-1.jsonl']);
});

test('bounded history keeps outstanding requests',t=>{
  const q=fixture(t);
  const id=q.start();
  for(let i=0;i<100;i++) q.start('low');
  assert.equal(q.job.approvals.length,80);
  assert.equal(q.cli()[0].id,id);
  q.end();
});
function history(q) {
  const text=readFileSync(join(q.dir,'approval-history-1.jsonl'),'utf8');
  assert(!/example.txt|password|fictional|action|reason/.test(text));
  const events=text.trim().split('\n').map(line=>JSON.parse(line));
  assert.equal(events.length,q.job.historyVersion);
  return events;
}
test('journal distinguishes DSH advice from decisions and tracks user escalation',t=>{
  const q=fixture(t);
  const id=q.start();
  q.cli(id,'escalate');
  q.poll();
  q.cli(id,'user-deny');
  q.poll();
  q.start('high');
  q.start('medium','{"password":"fictional"}');
  assert.deepEqual(history(q).map(x=>x.event),[
    'start','auto_ask','lead_wait','escalate','deny','start','auto_deny','start','auto_ask','unsafe'
  ]);
  const supervised=fixture(t,'supervised');
  supervised.cli(supervised.start('low'),'allow');
  supervised.poll();
  assert.deepEqual(history(supervised).map(x=>x.event),['start','auto_allow','lead_wait','allow']);
});
test('journal preserves every request across status rotation and cancellation',t=>{
  const q=fixture(t);
  q.start();
  for(let i=0;i<90;i++) q.start('low');
  q.end();
  const events=history(q);
  assert.equal(new Set(events.map(r=>r.id)).size,91);
  assert.equal(events.at(-1).event,'cancelled');
  assert.equal(q.job.approvals.length,80);
});

test('only tiered can accept an explicit medium allow automatically',t=>{
  const q=fixture(t);
  const id=q.start('medium',undefined,false,'allow');
  assert.deepEqual(q.sent,[{type:'decision',id,allow:true}]);
  assert.deepEqual(q.cli(),[]);
  assert.deepEqual(history(q).map(x=>x.event),['start','auto_allow']);
  assert.deepEqual(readdirSync(q.dir),['approval-history-1.jsonl']);
  const s=fixture(t,'supervised');
  const req=s.start('medium',undefined,false,'allow');
  assert.equal(s.sent.length,0);
  assert.equal(s.cli()[0].stage,'lead');
  s.cli(req,'deny');
  s.poll();
  assert.equal(s.sent[0].allow,false);
  assert.deepEqual(history(s).map(x=>x.event),['start','auto_allow','lead_wait','deny']);
});

test('medium allow cannot bypass hard stops and malformed verdicts cannot grant',t=>{
  const q=fixture(t);
  q.start('medium',undefined,true,'allow');
  q.start('medium',undefined,false,null);
  q.start('medium',undefined,false,'unknown');
  q.start('high',undefined,false,'allow');
  q.start('low',undefined,false,'deny');
  assert.deepEqual(q.sent.map(x=>x.allow),[false,false,false,false,false]);
  assert.deepEqual(q.cli(),[]);
  assert.equal(history(q)[2].event,'blocked');
});

test('native approval rejects sensitive actions, disallows protocol swaps and expires after transfer',t=>{
  const q=fixture(t,'sandbox');
  q.job.permission='read-only';
  q.job.approvalTimeout=5;
  const ask=args=>{
    const id=randomUUID();
    q.message({type:'native',id,tool:'write',action:JSON.stringify({
      file_path:'example.txt',sandbox_permissions:'workspace-write',justification:'unit test',...args
    })});
    return id;
  };
  assert.throws(()=>q.message({type:'start',id:randomUUID(),tool:'write'}));
  ask({file_path:'.env'});
  ask({sandbox_permissions:'read-only'});
  ask({justification:''});
  assert.equal(q.sent.length,3);
  const id=ask({});
  q.cli(id,'escalate');
  q.poll();
  assert.equal(q.cli()[0].stage,'user');
  q.expire();
  q.poll();
  assert.equal(q.job.approvals.at(-1).outcome,'expired');
  assert(q.sent.every(reply=>!reply.allow));
  assert(!readFileSync(join(q.dir,'approval-history-1.jsonl'),'utf8').includes('example.txt'));
  assert.throws(()=>q.cli(id,'user-allow'));
});

test('a review error remains fatal when its row leaves the recent cache',t=>{
  const q=fixture(t);
  q.start('error');
  for(let i=0;i<80;i++)q.start('low');
  assert.equal(q.job.approvals.length,80);
  assert.ok(q.job.approvals.every(r=>r.outcome==='allowed'));
  assert.equal(q.incomplete(),true);
});

test('ordinary tokenizer files pass preflight while credential paths stay blocked',()=>{
  assert.equal(reviewable(JSON.stringify({file_path:'src/tokenizer.mjs'})),true);
  for(const file_path of ['token.txt','accessToken.json','tokenSecret','credentials.json'])
    assert.equal(reviewable(JSON.stringify({file_path})),false);
});
