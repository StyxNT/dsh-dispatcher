import {readFileSync,writeFileSync} from 'node:fs';
import assert from 'node:assert/strict';

const args = process.argv.slice(2);
const send = e => console.log(JSON.stringify(e));
if (args.includes('--version')) { console.log('fixture'); process.exit(0); }
if (args.includes('--help')) { console.log('--json --session-id --permission-mode --approval-policy'); process.exit(0); }
const prompt = readFileSync(0,'utf8').split('Assignment from Codex:\n').at(-1);
const value = k => args[args.indexOf(k)+1];
const id = 'session-test';
assert.equal(value('--approval-policy'),'never');
assert.equal(args.at(-1),'-');
assert(!process.env.GH_TOKEN);
if (args.includes('--session-id')) assert.equal(value('--session-id'),id);
send({type:'session',sessionId:id});
send({type:'thinking',text:'private intermediate'});
send({type:'tool_call',input:'private intermediate'});
if (prompt.includes('hang')) await new Promise(resolve=>setTimeout(resolve,15000));
if (prompt.includes('edit:')) {
  assert.equal(value('--permission-mode'),'workspace-write');
  writeFileSync(prompt.includes('escape')?'extra.txt':'a.txt',args.includes('--session-id')?'second':'first');
} else assert.equal(value('--permission-mode'),'read-only');
if (prompt.includes('broken')) console.log('corrupted');
if (!prompt.includes('missing')) send({
  type:'final',sessionId:prompt.includes('mismatch')?'unexpected':id,
  reason:{kind:prompt.includes('aborted')?'aborted':'completed'},text:'OK token=fixture_value'
});
if (prompt.includes('nonzero')) process.exitCode=1;
