import {existsSync,readFileSync,writeFileSync} from 'node:fs';
import assert from 'node:assert/strict';

const args = process.argv.slice(2);
const send = e => console.log(JSON.stringify(e));
if (args.includes('--version')) { console.log('fixture'); process.exit(0); }
if (args.includes('--help')) { console.log('--json --session-id --permission-mode --approval-policy'); process.exit(0); }
const native=args[args.indexOf('--approval-policy')+1]==='ask';
if (process.send) {
  if (existsSync('no-plugin.fixture')) process.exit(1);
  process.send({type:'ready',bridge:native?'native':'model',mode:existsSync('bad-mode.fixture')?'sandbox':process.env.DISPATCH_BRIDGE});
}
const fullPrompt = readFileSync(0,'utf8');
assert.ok(fullPrompt.startsWith('You are a DSH worker supervised by the lead agent. '));
assert.ok(fullPrompt.includes('\nAssignment from the lead agent:\n'));
const prompt = fullPrompt.split('Assignment from the lead agent:\n').at(-1);
const value = k => args[args.indexOf(k)+1];
const id = 'session-test';
assert.ok(args.includes('--patch'));
const overlay=readFileSync(value('--patch'),'utf8');
if(prompt.includes('model-check'))assert.match(overlay,/model: "deepseek-v4-pro"\s+reasoningEffort: "high"/);
else assert.match(overlay,/model: deepseek-flash\s+reasoningEffort: max\s*(?:$|- insert:)/);
assert.match(overlay,/provider: deepseek-account/);
assert.equal(value('--approval-policy'),process.env.DISPATCH_BRIDGE?'ask':'never');
assert(!process.env.DISPATCHER_LEAD);
assert.equal(args.at(-1),'-');
assert(!process.env.GH_TOKEN);
for(const key of ['PGPASSWORD','DATABASE_URL','HF_TOKEN','OTHER_PRIVATE_VALUE'])
  assert(!(key in process.env));
assert(!process.env.CODEX_THREAD_ID);
assert(!process.env.DISPATCHER_THREAD_ID);
assert(!process.env.DISPATCHER_THREAD_TITLE);
if (args.includes('--session-id')) assert.equal(value('--session-id'),id);
send({type:'session',sessionId:id});
send({type:'status',phase:'step_start'});
send({type:'thinking',text:'fixture block password=hidden-test'});
send({type:'text',text:'checking fixture'});
send({type:'tool_call',tool:'read',callId:'one',input:{file_path:'a.txt',other:'private intermediate'}});
if(native && process.env.DISPATCH_BRIDGE==='sandbox'){
  assert.match(overlay,/native-plugin\.mjs/);
  assert.doesNotMatch(overlay,/review-plugin\.mjs/);
  const request=crypto.randomUUID();
  process.send({type:'native',id:request,tool:'write',action:JSON.stringify({
    file_path:'mock.txt',content:'data',sandbox_permissions:'workspace-write',justification:'fixture purpose'
  })});
  const answer=await new Promise(resolve=>process.once('message',resolve));
  assert.deepEqual(answer,{type:'decision',id:request,allow:!prompt.includes('deny')});
}else if(process.env.DISPATCH_BRIDGE==='graded'){
  assert.equal(native,true);
  const request=crypto.randomUUID();
  const action=JSON.stringify({file_path:'a.txt'});
  process.send({type:'start',id:request,tool:'read',action});
  process.send({type:'verdict',id:request,action,risk:'high',decision:'deny',hard:false,tokens:100});
  const answer=await new Promise(resolve=>process.once('message',resolve));
  assert.deepEqual(answer,{type:'decision',id:request,allow:false});
}else if (process.send) {
  assert.match(overlay,/dispatcher-review/);
  assert.equal(value('--permission-mode'),'read-only');
  const request=crypto.randomUUID();
  if(!native) {
    assert.match(overlay,/review-plugin\.mjs/);
    assert.match(fullPrompt,/Never weaken checks or request broader access/);
    process.send({type:'start',id:request,tool:'read'});
    process.send({type:'verdict',id:request,risk:'low',decision:'allow',tokens:300,hard:false});
  }else{
    const target=prompt.includes('full-test')?'danger-full-access':'workspace-write';
    const action=JSON.stringify({file_path:'mock.txt',sandbox_permissions:target,justification:'test write'});
    process.send({type:'start',id:request,tool:'write',target,action});
    const manual=prompt.includes('manual');
    process.send({type:'verdict',id:request,risk:manual||prompt.includes('medium')?'medium':'low',
      decision:manual?'deny':'allow',tokens:300,hard:false,action});
  }
  const answer = await new Promise(resolve=>process.once('message',resolve));
  assert.deepEqual(answer,{type:'decision',id:request,allow:true});
}
send({type:'tool_result',callId:'one',status:'completed',result:'private intermediate'});
send({type:'status',phase:'step_end',usage:{inputTokens:10,cacheReadTokens:18,cacheWriteTokens:2,outputTokens:4}});
if (prompt.includes('early-write')) writeFileSync('extra.txt','before stop');
if (prompt.includes('hang')) await new Promise(resolve=>setTimeout(resolve,15000));
if (prompt.includes('edit:')) {
  assert.equal(value('--permission-mode'),'workspace-write');
  if(!prompt.includes('noop'))writeFileSync(prompt.includes('escape')?'extra.txt':'a.txt',args.includes('--session-id')?'second':'first');
} else assert.equal(value('--permission-mode'),'read-only');
send({type:'text',text:'final copy'});
if (prompt.includes('broken')) console.log('corrupted');
if (!prompt.includes('missing')) send({
  type:'final',sessionId:prompt.includes('mismatch')?'unexpected':id,
  reason:{kind:prompt.includes('aborted')?'aborted':'completed'},text:'OK token=fixture_value'
});
if (prompt.includes('nonzero')) process.exitCode=1;
