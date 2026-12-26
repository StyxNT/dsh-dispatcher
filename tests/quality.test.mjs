import test from 'node:test';
import assert from 'node:assert/strict';
import {tmpdir} from 'node:os';
import {monitor,budgetOf} from '../skills/dsh-dispatcher/scripts/budget.mjs';
import {observe} from '../skills/dsh-dispatcher/scripts/observe.mjs';
import {audit} from '../skills/dsh-dispatcher/scripts/report.mjs';
import {approvalNativePolicy,approvalReviewTitle} from '../skills/dsh-dispatcher/web/approvals.mjs';
import {compatible} from '../skills/dsh-dispatcher/scripts/compat.mjs';

test('budget, elapsed and repetition warnings have their own cursor and do not cancel the job',async()=>{
  for(const invalid of [{repeat:1},{unknown:5},{warnTokens:1.2},false])assert.throws(()=>budgetOf(invalid));
  const job={id:'quality',attempt:1,status:'running',historyVersion:0,started:new Date(0).toISOString(),
    warnings:[],budget:budgetOf({maxElapsed:1,repeat:2,warnTools:2,warnTokens:100})};
  let now=100;
  const check=monitor(job,()=>now);
  const event={type:'tool_call',tool:'read',input:{file_path:'private-example.txt'}};
  assert.equal(check(event),false);
  assert.equal(check({...event,input:{file_path:'different'}}),false);
  job.tools=2;
  check(event);
  check(event);
  const observeOnce=cursor=>observe('events',['quality','--cursor',cursor],tmpdir(),()=>job);
  const old=Buffer.from(JSON.stringify([1,[['quality',1,0,'running']]])).toString('base64url');
  const batch=await observeOnce(old);
  assert.deepEqual(batch.events.map(e=>e.key),['warnTools','repeat']);
  assert.doesNotMatch(JSON.stringify(batch),/private-example/);
  assert.equal((await observeOnce(batch.cursor)).reason,'idle');
  now=2000;
  job.tokens=101;
  check();
  const next=await observeOnce(batch.cursor);
  assert.deepEqual(next.events.map(e=>e.key),['warnTokens','maxElapsed']);
  assert.equal(check(),false);
  assert.equal(next.active.length,1);
  job.status='reported';
  const end=await observeOnce(next.cursor);
  assert.deepEqual(end.events.map(e=>e.type),['completed']);
  job.attempt++;
  assert.equal((await observeOnce(end.cursor)).events.length,5);
});

test('evidence audits distinguish missing information and never execute worker instructions',()=>{
  const report={outcome:'completed',summary:'done',risks:[],skipped:[],blockers:[],changedFiles:['a'],
    checks:[{command:'node --test',exitCode:0}]};
  const job={role:'implement',base:'commit',files:['a'],requiredChecks:['node --test']};
  const flags=(data,opts={})=>audit({...job,...opts,answer:JSON.stringify({...report,...data})}).flags;
  assert.deepEqual(flags({}),[]);
  assert.deepEqual(flags({changedFiles:['b'],checks:[{command:'unknown'}]}),['files_mismatch','invalid_check','missing_required_check']);
  assert.ok(flags({checks:[{command:'node --test',exitCode:1}]}).includes('nonzero_check'));
  const green={command:'node --test',exitCode:0},red={...green,exitCode:1};
  assert.deepEqual(flags({checks:[red,green]}),['nonzero_check']);
  assert.deepEqual(flags({checks:[green,red]}),['nonzero_check','missing_required_check']);
  assert.ok(flags({outcome:'blocked',blockers:['missing']}).includes('incomplete'));
  assert.ok(flags({},{base:null,role:'investigate'}).includes('missing_sources'));
  assert.deepEqual(flags({sources:['src:1'],hypotheses:[]},{base:null,role:'investigate'}),[]);
  assert.ok(flags({findings:[{}]},{base:null,role:'review'}).includes('invalid_findings'));
  assert.equal(audit({answer:'free text'}).structured,false);
  assert.deepEqual(audit({answer:'not JSON',truncated:true}).flags,['truncated','unstructured']);
});
test('v3 display and compatibility preserve v2 and enforce minimum desktop version',()=>{
  assert.equal(approvalNativePolicy('tiered',3),'ask');
  assert.match(approvalReviewTitle('tiered',3),/含完全访问/);
  assert.match(approvalReviewTitle('tiered',2),/完全访问及未放行/);
  assert.equal(compatible('0.3.0-rc.5'),true);
  assert.equal(compatible('0.3.0-rc.4'),true);
  for(const v of ['0.3.0-rc.6','0.3.0-rc.10','0.3.0-rc.4+build','0.3.0','v0.4.0-alpha','1.0.0'])
    assert.equal(compatible(v),true,v);
  for(const v of ['0.3.0-rc.3','0.3.0-rc','0.3.0-beta.10','0.2.99','0.3.0-rc.04','0.03.0','1.0','1.0.0-','1.0.0+','unknown',null])
    assert.equal(compatible(v),false,v);
});
