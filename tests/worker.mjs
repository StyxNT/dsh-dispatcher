import {readFileSync,writeFileSync} from 'node:fs';
import assert from 'node:assert/strict';

const args = process.argv.slice(2);
const send = e => console.log(JSON.stringify(e));
if (args.includes('--version')) { console.log('fixture'); process.exit(0); }
if (args.includes('--help')) { console.log('--json --session-id --permission-mode --approval-policy'); process.exit(0); }
if (process.send) {
  if (process.env.TEST_NO_PLUGIN) process.exit(1);
  process.send({type:'ready'});
}
const fullPrompt = readFileSync(0,'utf8');
assert.ok(fullPrompt.startsWith('You are a DSH worker supervised by the lead agent. '));
assert.ok(fullPrompt.includes('\nAssignment from the lead agent:\n'));
const prompt = fullPrompt.split('Assignment from the lead agent:\n').at(-1);
const value = k => args[args.indexOf(k)+1];
const id = 'session-test';
assert.ok(args.includes('--patch'));
const overlay=readFileSync(value('--patch'),'utf8');
assert.match(overlay,/model: deepseek-flash\s+reasoningEffort: max\s*(?:$|- insert:)/);
assert.match(overlay,/provider: deepseek-account/);
assert.equal(value('--approval-policy'),'never');
assert.equal(args.at(-1),'-');
assert(!process.env.GH_TOKEN);
assert(!process.env.CODEX_THREAD_ID);
assert(!process.env.DISPATCHER_THREAD_ID);
assert(!process.env.DISPATCHER_THREAD_TITLE);
if (args.includes('--session-id')) assert.equal(value('--session-id'),id);
send({type:'session',sessionId:id});
send({type:'status',phase:'step_start'});
send({type:'thinking',text:'fixture block password=hidden-test'});
send({type:'text',text:'checking fixture'});
send({type:'tool_call',tool:'read',callId:'one',input:{file_path:'a.txt',other:'private intermediate'}});
if (process.send) {
  assert.match(overlay,/dispatcher-review/);
  assert.equal(value('--permission-mode'),'read-only');
  const request=crypto.randomUUID();
  process.send({type:'start',id:request,tool:'read'});
  const manual=prompt.includes('manual');
  process.send({type:'verdict',id:request,risk:manual||prompt.includes('medium')?'medium':'low',
    decision:manual?'deny':'allow',tokens:300,hard:false,action:manual?'{"file_path":"mock.txt"}':undefined});
  const answer = await new Promise(resolve=>process.once('message',resolve));
  assert.deepEqual(answer,{type:'decision',id:request,allow:true});
}
send({type:'tool_result',callId:'one',status:'completed',result:'private intermediate'});
send({type:'status',phase:'step_end',usage:{inputTokens:10,cacheReadTokens:18,cacheWriteTokens:2,outputTokens:4}});
if (prompt.includes('hang')) await new Promise(resolve=>setTimeout(resolve,15000));
if (prompt.includes('edit:')) {
  assert.equal(value('--permission-mode'),'workspace-write');
  writeFileSync(prompt.includes('escape')?'extra.txt':'a.txt',args.includes('--session-id')?'second':'first');
} else assert.equal(value('--permission-mode'),'read-only');
send({type:'text',text:'final copy'});
if (prompt.includes('broken')) console.log('corrupted');
if (!prompt.includes('missing')) send({
  type:'final',sessionId:prompt.includes('mismatch')?'unexpected':id,
  reason:{kind:prompt.includes('aborted')?'aborted':'completed'},text:'OK token=fixture_value'
});
if (prompt.includes('nonzero')) process.exitCode=1;
