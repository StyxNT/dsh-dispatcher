import test from 'node:test';
import assert from 'node:assert/strict';
import {installBridge} from '../skills/dsh-dispatcher/scripts/native-plugin.mjs';
import {leadSnapshot,leadLabel,approvalHistory} from '../skills/dsh-dispatcher/web/approvals.mjs';

function fixture(ask=async()=>true,mode='sandbox'){
  const handlers={}, forwarded=[], controller=new AbortController();
  const agent={session:{mode:'read-only',policy:'ask'}};
  const request={agent,signal:controller.signal,toolName:'write',callId:'a',reason:'escalate sandbox to workspace-write: sample'};
  const exec={agent,signal:controller.signal,name:'write',callId:'a',
    arguments:{file_path:'example.txt',content:'ok',sandbox_permissions:'workspace-write',justification:'sample'}};
  const ctx={on:(k,v)=>{handlers[k]=v;},tools:{guard:g=>{handlers.guard=g;}},
    workingDirectory:{ensure:async()=>process.cwd()},
    permissionPresets:{permissionState:s=>({sandbox:s.mode})},approval:{overrideOf:s=>s.policy}};
  installBridge(ctx,'read-only',async m=>{forwarded.push(m);return ask(m);},mode);
  const run=(overrides={},body=()=>handlers['approval/request']({...request,...overrides}))=>handlers['tools/execute'](exec,body);
  return {run,exec,controller,ctx,request,forwarded,handlers};
}

test('only a matching, live, single native request can receive allowed-once',async()=>{
  const q=fixture();
  const answer=()=>q.handlers['approval/request'](q.request);
  assert.equal(await answer(),'rejected');
  assert.deepEqual(await q.run({},async()=>[await answer(),await answer()]),['allowed-once','rejected']);
  assert.equal(q.forwarded.length,1);
  assert.deepEqual(JSON.parse(q.forwarded[0].action),q.exec.arguments);
  assert.equal(await fixture(async()=>false).run(),'rejected');
  assert.throws(()=>installBridge(q.ctx,'danger-full-access',async()=>true));
});

test('reject an unbound operation, changed scope, missing identity, remote host and invalid sandbox',async()=>{
  for(const change of [{agent:{}},{toolName:'pwsh'},{callId:'other'},{reason:'override'}]){
    const q=fixture();
    assert.equal(await q.run(change),'rejected');
    assert.equal(q.forwarded.length,0);
  }
  for(const mutate of [q=>q.exec.agent.session.mode='danger-full-access',
    q=>q.exec.agent.session.policy='never',q=>q.exec.host={},q=>q.exec.callId='',
    q=>q.ctx.workingDirectory.ensure=async()=>process.cwd()+'/different',
    q=>q.exec.arguments.sandbox_permissions=undefined,q=>q.controller.abort()]){
    const q=fixture();
    mutate(q);
    assert.equal(await q.run(),'rejected');
    assert.equal(q.forwarded.length,0);
  }
});

test('cancellation, mutated tool arguments or policy changes invalidate a late decision',async()=>{
  for(const mutate of [q=>q.controller.abort(),q=>q.ctx.workingDirectory.ensure=async()=>process.cwd()+'/changed',
    q=>q.exec.arguments.file_path='changed.txt',
    q=>q.exec.agent.session.policy='never']){
    const q=fixture(async()=>{mutate(q);return true;});
    assert.equal(await q.run(),'rejected');
    assert.equal(q.forwarded.length,1);
  }
});

test('overlapping calls use their own snapshots and decisions',async()=>{
  const q=fixture(async m=>JSON.parse(m.action).file_path==='example.txt');
  const other={...q.exec,callId:'b',arguments:{...q.exec.arguments,file_path:'b.txt'}};
  const both=await Promise.all([q.run(),q.handlers['tools/execute'](other,()=>q.handlers['approval/request']({...q.request,callId:'b'}))]);
  assert.deepEqual(both,['allowed-once','rejected']);
  assert.notEqual(q.forwarded[0].id,q.forwarded[1].id);
});

test('host badge and escalation history accept only known fields',()=>{
  assert.equal(leadLabel({agent:'codex',sandbox:'workspace-write',policy:'on-request',reviewer:'auto_review'}),
    '主代理 · Codex · 工作区写入 · 按需申请 · 自动复核');
  assert.equal(leadSnapshot({agent:'codex',secret:'x'}),null);
  assert.equal(leadSnapshot({sandbox:'constructor'}),null);
  assert.equal(leadLabel(null),'主代理宿主权限未记录');
  const at=new Date().toISOString();
  const row={at,updated:at,id:crypto.randomUUID(),event:'native_ask',tool:'write',stage:'lead',by:'lead',outcome:'pending'};
  assert.equal(approvalHistory([{...row,target:'danger-full-access'}])[0].target,'danger-full-access');
  assert.equal(approvalHistory([{...row,target:'arbitrary'}])[0].target,undefined);
});


test('tiered never reviews ordinary tools and reviews only one bound escalation',async()=>{
  const q=fixture(async()=>true,'tiered');
  assert.equal(q.handlers['tools/pre-execute'],undefined);
  const plain={...q.exec,name:'read',arguments:{file_path:'example.txt'}};
  assert.equal(q.handlers.guard(plain),undefined);
  assert.equal(await q.handlers['tools/execute'](plain,async()=>42),42);
  assert.equal(q.forwarded.length,0);
  assert.equal(await q.run(),'allowed-once');
  assert.equal(q.forwarded.length,1);
  assert.equal(q.forwarded[0].target,'workspace-write');
  assert.equal(q.forwarded[0].type,'start');
});

test('supervised reviews ordinary calls and native escalations exactly once each',async()=>{
  const q=fixture(async()=>true,'supervised');
  const gate=q.handlers['tools/pre-execute'];
  const next=async()=>({kind:'allow'});
  const ordinary={...q.exec,name:'read',arguments:{file_path:'example.txt'}};
  assert.equal((await gate(ordinary,next)).kind,'allow');
  assert.equal(q.handlers.guard(ordinary),undefined);
  assert.ok(q.handlers.guard(ordinary));
  assert.equal(q.forwarded.length,1);
  assert.equal(q.forwarded[0].target,undefined);
  assert.equal((await gate(q.exec,next)).kind,'allow');
  assert.equal(q.handlers.guard(q.exec),undefined);
  assert.equal(q.forwarded.length,1);
  assert.equal(await q.run(),'allowed-once');
  assert.equal(q.forwarded.length,2);
  assert.equal(q.forwarded[1].target,'workspace-write');
  assert.equal((await gate({...q.exec,name:'read'},next)).kind,'deny');
  assert.equal((await gate({...q.exec,arguments:{...q.exec.arguments,sandbox_permissions:'read-only'}},next)).kind,'deny');
  assert.equal((await gate(ordinary,next)).kind,'allow');
  ordinary.arguments.file_path='changed';
  assert.ok(q.handlers.guard(ordinary));
});

test('supervised cannot proceed when a regular tool is refused',async()=>{
  const q=fixture(async()=>false,'supervised');
  const read={...q.exec,name:'read',arguments:{file_path:'example.txt'}};
  const outcome=await q.handlers['tools/pre-execute'](read,()=>assert.fail('refused'));
  assert.equal(outcome.kind,'deny');
  assert.ok(q.handlers.guard(read));
});


test('graded invokes its reviewer once per ordinary or escalating tool',async()=>{
  const q=fixture(async()=>true,'graded');
  const gate=q.handlers['tools/pre-execute'];
  const next=async()=>({kind:'allow'});
  const read={...q.exec,name:'read',arguments:{file_path:'example.txt'}};
  assert.equal((await gate(read,next)).kind,'allow');
  assert.equal(q.handlers.guard(read),undefined);
  assert.equal(q.forwarded[0].action,JSON.stringify(read.arguments));
  assert.equal((await gate(q.exec,next)).kind,'allow');
  assert.equal(q.handlers.guard(q.exec),undefined);
  assert.equal(q.forwarded.length,1);
  assert.equal(await q.run(),'allowed-once');
  assert.equal(q.forwarded.length,2);
  assert.equal(q.forwarded[1].target,'workspace-write');
});
