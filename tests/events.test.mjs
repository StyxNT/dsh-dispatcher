import test from 'node:test';
import assert from 'node:assert/strict';
import { join, resolve } from 'node:path';
import { createTracker } from '../skills/dsh-dispatcher/scripts/events.mjs';

const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const cwd = resolve('tracker-workspace-fixture');
const call = (callId, tool, input) => ({ type: 'tool_call', callId, tool, input });
const result = (callId, status, value) => ({ type: 'tool_result', callId, status, result: value });
const step = usage => ({ type: 'status', phase: 'step_end', usage });

test('initializes once and keeps tools under caller control', () => {
  const job = { cwd, tools: 0 };
  const feed = createTracker(job);
  assert.deepEqual(job.events, []);
  assert.equal(job.tokens, null);
  assert.equal(feed(call('c1', 'read_file', { file_path: join(cwd, 'src', 'app.js') })), true);
  assert.equal(job.tools, 0);
  assert.equal(job.events.length, 1);
  assert.equal(job.events[0].tool, 'read_file');
  assert.equal(job.events[0].detail, 'src/app.js');
  assert.equal(job.events[0].status, 'running');
  assert.match(job.events[0].at, ISO);
  assert.equal(JSON.stringify(job).includes('c1'), false);
  assert.equal(feed({ type: 'thinking', text: 'private reasoning' }), false);
  assert.equal(feed(null), false);
});

test('redacts external paths, sensitive files, commands and result bodies', () => {
  const job = { cwd, tools: 0, events: ['stale'], tokens: 99 };
  const feed = createTracker(job);
  assert.deepEqual(job.events, []);
  assert.equal(job.tokens, null);

  const external = resolve(cwd, '..', 'outside', 'private.txt');
  feed(call('p1', 'read_file', { file_path: external }));
  assert.equal(job.events.at(-1).detail, '[hidden]');

  for (const file of [
    join(cwd, '.env'),
    join(cwd, '.env.local'),
    join(cwd, '.git', 'config'),
    join(cwd, '.ssh', 'id_rsa'),
    join(cwd, '.aws', 'credentials'),
    join(cwd, 'config', 'credentials.json'),
    join(cwd, 'certs', 'server.pem'),
    join(cwd, 'logs', 'token.txt')
  ]) {
    feed(call('secret-' + file, 'read_file', { file_path: file }));
    assert.equal(job.events.at(-1).detail, '[hidden]', file);
  }
  feed(call('traverse', 'read_file', { path: '../outside.txt' }));
  assert.equal(job.events.at(-1).detail, '[hidden]');
  feed(call('relative', 'read_file', { path: 'src/lib.mjs' }));
  assert.equal(job.events.at(-1).detail, 'src/lib.mjs');

  const commands = [
    ['npm test -- --token supersecret', 'npm test'],
    ['npm run build -- --apiKey=supersecret', 'npm run build'],
    ['node --test tests/private.test.mjs', 'node --test'],
    ['git status --short', 'git status --short'],
    ['git log --grep=searchterm --author=private', 'git log'],
    ['grep -rn "searchterm" src/private', 'grep -rn'],
    ['rg -n searchterm .', 'rg -n'],
    ['pwsh -NoProfile -Command "Get-Content .env"', 'pwsh -NoProfile'],
    ['curl https://example.invalid/?token=supersecret', 'command'],
    ['API_KEY=supersecret npm test', 'command'],
    ['npm test; cat .env', 'npm test']
  ];
  for (const [command, expected] of commands) {
    const id = 'cmd-' + command;
    feed(call(id, 'bash', { command }));
    const detail = job.events.at(-1).detail;
    assert.equal(detail, expected, command);
    assert.equal(/supersecret|searchterm|private\.test|API_KEY/.test(detail), false);
  }

  feed(call('ok', 'bash', { command: 'npm test --silent' }));
  assert.equal(feed(result('ok', 'completed', '12 passed, 1 failed\nraw secret body')), true);
  const done = job.events.at(-1);
  assert.equal(done.status, 'completed');
  assert.equal(done.output, '12 passed, 1 failed');
  assert.match(done.finished, ISO);
  assert.equal(/raw secret|\n/.test(JSON.stringify(done)), false);

  feed(call('exit', 'bash', { command: 'npm test' }));
  feed(result('exit', 'error', '{"exitCode":2,"stderr":"supersecret token"}'));
  assert.equal(job.events.at(-1).status, 'error');
  assert.equal(job.events.at(-1).output, 'exit 2');

  feed(call('plain', 'bash', { command: 'npm test' }));
  feed(result('plain', 'completed', 'password=supersecret without safe summary'));
  assert.equal('output' in job.events.at(-1), false);

  feed(call('badtool', 'bad tool/name [secret]', {}));
  assert.equal(job.events.at(-1).tool, 'tool');
});

test('concurrently backfills out-of-order results without exposing call ids', () => {
  const job = { cwd, tools: 0 };
  const feed = createTracker(job);
  feed(call('a', 'read_file', { path: 'src/a.js' }));
  feed(call('b', 'bash', { command: 'npm test' }));
  feed(call('c', 'grep', { path: 'src/c.js' }));
  assert.equal(feed(result('b', 'error', 'exit code: 1')), true);
  assert.equal(feed(result('a', 'completed', '1 passed')), true);
  assert.equal(feed(result('missing', 'completed', 'secret')), false);
  assert.equal(feed(result('a', 'completed', '1 passed')), false);
  assert.equal(job.events.find(e => e.detail === 'src/a.js').status, 'completed');
  assert.equal(job.events.find(e => e.detail === 'npm test').status, 'error');
  assert.equal(job.events.find(e => e.detail === 'src/c.js').status, 'running');
  assert.equal(JSON.stringify(job).includes('"a"'), false);
});

test('accumulates known token usage and keeps unknown usage null', () => {
  const job = { cwd, tools: 0 };
  const feed = createTracker(job);
  assert.equal(feed(step({})), false);
  assert.equal(feed(step({ inputTokens: 4 })), false);
  assert.equal(job.tokens, null);
  assert.equal(feed(step({ totalTokens: 10, inputTokens: 4, outputTokens: 6 })), true);
  assert.equal(job.tokens, 10);
  assert.equal(feed(step({ inputTokens: 3, outputTokens: 2 })), true);
  assert.equal(job.tokens, 15);
  assert.equal(feed(step({ totalTokens: 5 })), true);
  assert.equal(job.tokens, 20);
  assert.equal(feed(step({ totalTokens: -1, inputTokens: 1, outputTokens: 1 })), true);
  assert.equal(job.tokens, 22);
  assert.equal(feed(step({ totalTokens: 0 })), false);
  assert.equal(feed({ type: 'status', phase: 'step_start', usage: { totalTokens: 99 } }), false);
  assert.equal(job.tokens, 22);
});

test('reads patch file headers but never accepts body content or external paths', () => {
  const job = {cwd};
  const feed = createTracker(job);
  feed(call('patch', 'apply_patch', {input: [
    '*** Begin Patch', '*** Update File: queue.mjs', '+secret body',
    '*** Add File: queue.example.mjs', '*** Update File: .env',
    '*** Move to: ../private', '*** End Patch'
  ].join('\n')}));
  assert.equal(job.events[0].detail, 'queue.mjs · queue.example.mjs · [hidden]');
  feed(result('patch','completed','untrusted 32 passed'));
  assert.equal(job.events[0].output,undefined);
});

test('keeps only the newest 160 events', () => {
  const job = { cwd, tools: 0 };
  const feed = createTracker(job);
  for (let i = 0; i < 200; i++)
    feed(call('id-' + i, 'read_file', { path: `src/file-${i}.js` }));
  assert.equal(job.events.length, 160);
  assert.equal(job.events[0].detail, 'src/file-40.js');
  assert.equal(job.events.at(-1).detail, 'src/file-199.js');
  assert.equal(feed(result('id-0', 'completed', 'no longer tracked')), false);
  assert.equal(job.events.length, 160);
});

test('timing stops at first committed message and excludes tool execution',()=>{
  let now=0;
  const job={cwd};
  const feed=createTracker(job,()=>now);
  const start=()=>feed({type:'status',phase:'step_start'});
  start();
  now=100;
  feed({type:'thinking',text:'excluded-event-body'});
  now=150;
  feed(call('read','read',{path:'a.txt'}));
  now=3100;
  feed(result('read','completed','excluded-event-body'));
  feed(step({inputTokens:20,cacheReadTokens:70,cacheWriteTokens:10,outputTokens:15}));
  start();
  now=3500;
  feed({type:'text',text:'excluded-event-body'});
  now=3550;
  feed(step({inputTokens:10,cacheReadTokens:90,outputTokens:35}));
  assert.deepEqual(job.usage,{input:200,output:50,cacheRead:160,cacheInput:200,
    elapsedMs:500,timedOutput:50,context:135});
  assert.equal(job.tokens,250);
  feed(step({inputTokens:5,outputTokens:10}));
  assert.equal(job.usage.timedOutput,50);
  assert.equal(job.usage.context,15);
  assert.equal(job.usage.cacheInput,200);
  assert.equal(JSON.stringify(job).includes('excluded-event-body'),false);
});
