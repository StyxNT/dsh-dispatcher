import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, mkdirSync, rmSync, existsSync } from 'node:fs';
import { join, basename } from 'node:path';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';

test('dashboard presents safe status, history, diff and guarded cancellation',async t=>{
  const base=mkdtempSync(join(tmpdir(),'monitor-'));
  process.env.DISPATCHER_HOME=base;
  const {createDashboard}=await import('../scripts/dashboard.mjs');
  const http=createDashboard();
  await new Promise(resolve=>http.listen(0,'127.0.0.1',resolve));
  t.after(()=>{ http.close();rmSync(base,{recursive:true,force:true}); });
  const url='http://127.0.0.1:'+http.address().port;
  const headers={'x-dispatcher':'local'};
  const get=path=>fetch(url+path,{headers});
  assert.equal((await fetch(url+'/')).status,200);
  const html=await (await fetch(url+'/?view=inbox')).text();
  assert(!html.includes('data-mode'));
  assert.match(html,/data-tab="dialogue"[\s\S]*data-tab="flow"[\s\S]*data-tab="diff"/);
  assert.match(html,/id="splitter" role="separator"/);
  assert.match((await fetch(url+'/splitter.mjs')).headers.get('content-type'),/javascript/);
  assert.match((await fetch(url+'/filter.mjs')).headers.get('content-type'),/javascript/);
  assert.equal((await fetch(url+'/inbox.woff2')).headers.get('content-type'),'font/woff2');
  assert.equal((await fetch(url+'/api/tasks')).status,403);
  assert.equal((await fetch(url+'/api/tasks',{headers:{...headers,origin:'https://example.invalid'}})).status,403);
  assert.deepEqual(await (await get('/api/tasks')).json(),[]);
  const dir=join(base,'tasks','example'), tree=join(dir,'tree');
  mkdirSync(tree,{recursive:true});
  const git=(...a)=>execFileSync('git',a,{cwd:tree,encoding:'utf8',stdio:'pipe'}).trim();
  git('init','-q');
  writeFileSync(join(tree,'a.js'),'old\n');
  git('add','a.js');
  git('-c','user.name=Demo','-c','user.email=demo@example.invalid','commit','-qm','Initial');
  writeFileSync(join(tree,'a.js'),'new\npassword="PRIVATE"\n');
  writeFileSync(join(tree,'b.js'),'hello\n');
  writeFileSync(join(tree,'other.js'),'PRIVATE');
  writeFileSync(join(tree,'.env'),'PRIVATE');
  const job={id:'example',attempt:2,repo:base,cwd:tree,base:git('rev-parse','HEAD'),scope:['a.js','b.js','.env'],
    status:'running',pid:process.pid,started:new Date().toISOString(),session:'PRIVATE',answer:'PRIVATE',error:'PRIVATE'};
  writeFileSync(join(dir,'state.json'),JSON.stringify(job));
  writeFileSync(join(dir,'round-1.json'),JSON.stringify({...job,status:'reported',attempt:1,review:'revise'}));
  writeFileSync(join(dir,'running.lock'),'running');
  const addTask=(name,data)=>{
    const taskDir=join(base,'tasks',name);
    mkdirSync(taskDir,{recursive:true});
    writeFileSync(join(taskDir,'state.json'),JSON.stringify({id:name,status:'reported',started:'2025-01-01T00:00:00.000Z',...data}));
    return join(taskDir,'state.json');
  };
  addTask('same-dir',{repo:base,started:'2025-01-01T00:00:01.000Z'});
  addTask('other-same-dir',{repo:base,started:'2025-01-01T00:00:02.000Z'});
  const sharedA=join(base,'secret-parent-a','shared-name');
  const sharedB=join(base,'secret-parent-b','shared-name');
  addTask('same-name-a',{repo:sharedA,started:'2025-01-01T00:00:03.000Z'});
  addTask('same-name-b',{repo:sharedB,started:'2025-01-01T00:00:04.000Z'});
  addTask('legacy-no-repo',{started:'2025-01-01T00:00:05.000Z'});
  if(process.platform==='win32'){
    addTask('upper-repo',{repo:base.toUpperCase(),started:'2025-01-01T00:00:06.000Z'});
    addTask('trailing-repo',{repo:base+'\\',started:'2025-01-01T00:00:07.000Z'});
    writeFileSync(join(dir,'round-2.json'),JSON.stringify({...job,attempt:2,repo:base.toUpperCase()}));
  }
  const task='/api/tasks/example';
  for(const path of ['/api/tasks',task,task+'/1'])assert(!(await (await get(path)).text()).includes('PRIVATE'));
  assert.equal((await (await get(task+'/1')).json()).review,'revise');
  const tasks=await (await get('/api/tasks')).json();
  const byId=Object.fromEntries(tasks.map(row=>[row.id,row]));
  const detail=await (await get(task)).json();
  const history=await (await get(task+'/1')).json();
  assert.match(detail.workspaceId,/^[0-9a-f]{16,}$/);
  assert.equal(detail.workspaceId,history.workspaceId);
  assert.equal(detail.workspaceId,byId.example.workspaceId);
  assert.equal(byId.example.workspaceId,byId['same-dir'].workspaceId);
  assert.equal(byId.example.workspaceId,byId['other-same-dir'].workspaceId);
  assert.equal(byId.example.project,basename(base));
  assert.equal(byId['same-dir'].project,byId.example.project);
  assert.equal(byId['same-name-a'].project,'shared-name');
  assert.equal(byId['same-name-b'].project,'shared-name');
  assert.notEqual(byId['same-name-a'].workspaceId,byId['same-name-b'].workspaceId);
  assert.equal(byId['legacy-no-repo'].workspaceId,'unknown');
  assert.equal(byId['legacy-no-repo'].project,'未知工作区');
  const override=join(dir,'project.json');
  writeFileSync(override,JSON.stringify({root:sharedA}));
  for(const p of [task,task+'/1']){
    const mapped=await (await get(p)).json();
    assert.equal(mapped.workspaceId,byId['same-name-a'].workspaceId);
    assert.equal(mapped.project,'shared-name');
  }
  writeFileSync(override,'invalid');
  assert.equal((await (await get(task)).json()).workspaceId,detail.workspaceId);
  for(const path of ['/api/tasks',task,task+'/1','/api/tasks/same-name-a','/api/tasks/same-name-b']){
    const text=await (await get(path)).text();
    assert(!text.includes('secret-parent-a'));
    assert(!text.includes('secret-parent-b'));
    assert(!text.includes(base));
  }
  if(process.platform==='win32'){
    assert.equal(byId['upper-repo'].workspaceId,detail.workspaceId);
    assert.equal(byId['trailing-repo'].workspaceId,detail.workspaceId);
    assert.equal((await (await get(task+'/2')).json()).workspaceId,detail.workspaceId);
  }
  const diff=await (await get(task+'/diff')).json();
  assert.match(JSON.stringify(diff),/\+new/);
  assert.match(JSON.stringify(diff),/\+hello/);
  assert(!JSON.stringify(diff).includes('PRIVATE'));
  const dialogueDir=join(base,'tasks','dialogue-task');
  addTask('dialogue-task',{repo:base,attempt:2,status:'reported',
    answer:'round two reply\ntoken=REPLY_SECRET',truncated:false,
    started:'2025-01-01T00:00:08.000Z'});
  writeFileSync(join(dialogueDir,'request-1.json'),JSON.stringify({
    text:'first request line\npassword=REQUEST_SECRET_ONE\nhttps://user:urlsecret@example.com/a',
    truncated:false
  }));
  writeFileSync(join(dialogueDir,'request-2.json'),JSON.stringify({
    text:'second request line\nAuthorization: Bearer REQUEST_SECRET_TWO\nC:\\Users\\Alice\\repo',
    truncated:false
  }));
  writeFileSync(join(dialogueDir,'round-1.json'),JSON.stringify({
    id:'dialogue-task',attempt:1,status:'reported',
    started:'2025-01-01T00:00:08.000Z',
    answer:'round one reply token=ROUND_SECRET_ONE',truncated:false
  }));
  addTask('long-dialogue',{attempt:1,status:'reported',
    answer:'R'.repeat(40000),truncated:false,
    started:'2025-01-01T00:00:09.000Z'});
  writeFileSync(join(base,'tasks','long-dialogue','request-1.json'),
    JSON.stringify({text:'Q'.repeat(40000),truncated:true}));
  const dialogue=async path=>(await get(path)).json();
  const current=await dialogue('/api/tasks/dialogue-task/dialogue');
  assert.deepEqual(Object.keys(current).sort(),
    ['attempt','reply','replyTruncated','request','requestTruncated'].sort());
  assert.equal(current.attempt,2);
  assert.equal(current.request,'second request line\nAuthorization: [REDACTED]\n~\\repo');
  assert.equal(current.reply,'round two reply\ntoken=[REDACTED]');
  assert.equal(current.requestTruncated,false);
  assert.equal(current.replyTruncated,false);
  const firstRound=await dialogue('/api/tasks/dialogue-task/dialogue/1');
  assert.equal(firstRound.attempt,1);
  assert.equal(firstRound.request,'first request line\npassword=[REDACTED]\nhttps://[REDACTED]@example.com/a');
  assert.equal(firstRound.reply,'round one reply token=[REDACTED]');
  assert.equal(firstRound.requestTruncated,false);
  assert.equal(firstRound.replyTruncated,false);
  assert.equal(existsSync(join(dialogueDir,'request-3.json')),false);
  for(const path of ['/api/tasks/dialogue-task/dialogue','/api/tasks/dialogue-task/dialogue/1']){
    const text=await (await get(path)).text();
    for(const secret of ['REQUEST_SECRET_ONE','REQUEST_SECRET_TWO','REPLY_SECRET',
      'ROUND_SECRET_ONE','urlsecret','Alice'])
      assert(!text.includes(secret),secret);
  }
  assert.deepEqual(await dialogue('/api/tasks/legacy-no-repo/dialogue'),
    {attempt:1,request:null,reply:null,requestTruncated:false,replyTruncated:false});
  writeFileSync(join(dialogueDir,'activity-2.json'),JSON.stringify({blocks:[
    {type:'thinking',at:job.started,after:0,text:'fixture block token=BLOCK_SECRET',raw:'PRIVATE'},
    {type:'tool_result',at:job.started,after:0,text:'PRIVATE'}
  ]}));
  const statePath=join(dialogueDir,'state.json');
  const updated={...JSON.parse(readFileSync(statePath)),activityVersion:1,preset:'flash-max'};
  writeFileSync(statePath,JSON.stringify(updated));
  const sample={input:100,output:40,cacheRead:80,cacheInput:100,context:140,timedOutput:40,elapsedMs:400,extra:'PRIVATE'};
  const numericPath=join(dialogueDir,'usage-2.json');
  writeFileSync(numericPath,JSON.stringify({started:'mismatch',usage:sample}));
  assert.equal((await dialogue('/api/tasks/dialogue-task')).usage,null);
  writeFileSync(numericPath,JSON.stringify({started:updated.started,window:1048576,usage:sample}));
  const measured=await dialogue('/api/tasks/dialogue-task');
  assert.equal(measured.usage.window,1048576);
  assert.equal(measured.usage.cacheRead,80);
  assert.equal(measured.usage.extra,undefined);
  assert.equal((await dialogue('/api/tasks/dialogue-task/1')).usage,null);
  writeFileSync(statePath,JSON.stringify({...updated,usage:{...sample,context:320,output:'PRIVATE'}}));
  const liveUsage=(await dialogue('/api/tasks/dialogue-task')).usage;
  assert.equal(liveUsage.context,320);
  assert.equal(liveUsage.output,null);
  assert.equal(liveUsage.extra,undefined);
  const updatedDialogue=await dialogue('/api/tasks/dialogue-task/dialogue');
  assert.equal(updatedDialogue.activity.blocks.length,1);
  assert.equal(updatedDialogue.activity.blocks[0].text,'fixture block token=[REDACTED]');
  assert(!JSON.stringify(updatedDialogue).includes('PRIVATE'));
  assert.equal((await dialogue('/api/tasks/dialogue-task/dialogue/1')).activity,undefined);
  for(const path of ['/api/tasks','/api/tasks/dialogue-task']){
    assert(!(await (await get(path)).text()).includes('fixture block'));
  }
  const long=await dialogue('/api/tasks/long-dialogue/dialogue');
  assert.equal(long.attempt,1);
  assert.equal(long.request.length,32000);
  assert.equal(long.reply.length,32000);
  assert.equal(long.requestTruncated,true);
  assert.equal(long.replyTruncated,true);
  assert.equal((await fetch(url+'/api/tasks/dialogue-task/dialogue')).status,403);
  assert.equal((await fetch(url+'/api/tasks/dialogue-task/dialogue',{headers:{...headers,origin:'https://example.invalid'}})).status,403);
  assert.equal((await fetch(url+'/api/tasks/dialogue-task/dialogue',{headers:{...headers,'sec-fetch-site':'cross-site'}})).status,403);
  assert.equal((await fetch(url+'/api/tasks/dialogue-task/dialogue',{headers:{'x-dispatcher':'remote'}})).status,403);
  assert.equal((await fetch(url+'/api/tasks/dialogue-task/dialogue',{method:'POST',headers})).status,405);
  for(const path of ['/api/tasks/dialogue-task/dialogue/0','/api/tasks/dialogue-task/dialogue/abc',
    '/api/tasks/dialogue-task/dialogue/9','/api/tasks/missing-task/dialogue','/api/tasks/..%2Fx/dialogue'])
    assert.equal((await get(path)).status,404,path);
  for(const path of ['/api/tasks','/api/tasks/dialogue-task','/api/tasks/dialogue-task/1']){
    const text=await (await get(path)).text();
    for(const secret of ['REQUEST_SECRET_ONE','REQUEST_SECRET_TWO','REPLY_SECRET',
      'ROUND_SECRET_ONE','second request line','round two reply'])
      assert(!text.includes(secret),secret);
    const body=JSON.parse(text);
    for(const row of Array.isArray(body)?body:[body])
      for(const key of ['request','reply','dialogue','requestTruncated','replyTruncated'])
        assert.equal(row[key],undefined,key);
  }
  const cancel=(started)=>fetch(url+task+'/cancel',{method:'POST',headers:{...headers,'x-started':started}});
  assert.equal((await get(task+'/cancel')).status,405);
  assert.equal((await cancel('old')).status,409);
  assert.equal((await cancel(job.started)).status,202);
  assert.equal(readFileSync(join(dir,'cancel'),'utf8'),'cancel');
});
