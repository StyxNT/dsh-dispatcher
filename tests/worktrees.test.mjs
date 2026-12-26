import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtempSync,mkdirSync,readFileSync,writeFileSync,existsSync,unlinkSync,rmSync,realpathSync,symlinkSync,renameSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

test('worktree manager requires a complete main snapshot and a fresh local preview',async t=>{
  const home=realpathSync(mkdtempSync(join(tmpdir(),'trees-')));
  t.after(()=>rmSync(home,{recursive:true,force:true}));
  process.env.DISPATCHER_HOME=home;
  const {inspectTree}=await import('../skills/dsh-dispatcher/scripts/cleanup.mjs');
  const repo=join(home,'project'),dir=join(home,'tasks','sample'),cwd=join(dir,'tree');
  mkdirSync(dir,{recursive:true});
  mkdirSync(repo);
  const git=(...args)=>execFileSync('git',args,{cwd:repo,encoding:'utf8',stdio:'pipe'}).trim();
  const commit=()=>{
    git('add','-A');
    git('-c','user.name=Fixture','-c','user.email=example@example.invalid','commit','-qm','test');
    return git('rev-parse','HEAD');
  };
  const files=['edit','remove','新增 文件'];
  git('init','-q','-b','main');
  git('config','core.autocrlf','false');
  writeFileSync(join(repo,'edit'),'before');
  writeFileSync(join(repo,'remove'),'before');
  writeFileSync(join(repo,'.gitignore'),'ignored');
  const base=commit();
  git('worktree','add','--detach',cwd,base);
  const job={id:'sample',attempt:1,repo,cwd,base,scope:files,files,status:'reported',review:'accept',
    workMode:'worktree',requestedWorkMode:'worktree'};
  const state=join(dir,'state.json');
  writeFileSync(state,JSON.stringify(job));
  for(const folder of [repo,cwd]){
    writeFileSync(join(folder,'edit'),'after');
    unlinkSync(join(folder,'remove'));
  }
  writeFileSync(join(cwd,files[2]),'hello');
  commit();
  const check=extra=>inspectTree(dir,{...job,...extra}).state;
  assert.equal(check(),'changes');
  writeFileSync(join(repo,files[2]),'hello');
  assert.equal(check(),'changes');
  const head=commit();
  assert.equal(check(),'integrated');
  assert.equal(check({status:'failed'}),'ineligible');
  assert.equal(check({scope:['edit']}),'changes');
  assert.equal(check({files:files.slice(0,2)}),'changes');
  assert.equal(check({workMode:undefined}),'legacy');
  git('switch','-c','feature');
  assert.equal(check(),'changes');
  git('switch','main');
  writeFileSync(join(cwd,'ignored'),'local');
  assert.equal(check(),'changes');
  unlinkSync(join(cwd,'ignored'));
  const {createDashboard}=await import('../skills/dsh-dispatcher/scripts/dashboard.mjs');
  const opened=[];
  const server=createDashboard({openDirectory:path=>opened.push(path)});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>server.close());
  const url='http://127.0.0.1:'+server.address().port;
  const headers={'X-Dispatcher':'local'};
  const scan=async()=>await (await fetch(url+'/api/worktrees',{headers})).json();
  assert.equal((await fetch(url+'/api/worktrees')).status,403);
  assert.match(await (await fetch(url+'/?view=worktrees')).text(),/id="treeInfo"/);
  assert.match((await fetch(url+'/trees.mjs')).headers.get('content-type'),/javascript/);
  const [row]=await scan();
  assert.equal(row.state,'integrated');
  assert.equal(row.commit,head);
  assert.equal(row.project,'project');
  assert(!JSON.stringify(row).includes('trees-'));
  assert.match(row.key,/^[0-9a-f]{64}$/);
  const open=(options={})=>fetch(url+'/api/worktrees/sample/open',{
    method:'POST',headers:{...headers,Origin:url},...options
  });
  assert.equal(row.canOpen,true);
  assert.equal((await open({method:'GET'})).status,405);
  assert.equal((await open({headers})).status,403);
  assert.equal((await open({headers:{Origin:url}})).status,403);
  assert.equal((await open({headers:{...headers,Origin:'https://example.invalid'}})).status,403);
  assert.equal((await open({body:JSON.stringify({path:repo})})).status,400);
  assert.equal((await open()).status,200);
  assert.deepEqual(opened,[cwd]);
  assert.equal(readFileSync(state,'utf8'),JSON.stringify(job));
  assert.equal(readFileSync(join(cwd,'edit'),'utf8'),'after');
  for(const patch of [{cwd:repo},{workMode:'direct'},{id:'other'},{treeState:'removed'}]){
    writeFileSync(state,JSON.stringify({...job,...patch}));
    assert.equal((await open()).status,404);
  }
  writeFileSync(state,JSON.stringify({...job,workMode:undefined}));
  assert.equal((await open()).status,200);
  const saved=join(dir,'saved');
  renameSync(cwd,saved);
  assert.equal((await open()).status,404);
  await t.test('refuses a redirected tree even if its target is a checkout',async t=>{
    try{symlinkSync(saved,cwd,'junction');}
    catch(err){
      if(err.code==='EPERM')return t.skip('Sandbox blocks creation of directory links');
      throw err;
    }
    try{
      assert.equal((await open()).status,404);
      assert.equal((await scan())[0].canOpen,false);
    }finally{unlinkSync(cwd);}
  });
  renameSync(saved,cwd);
  writeFileSync(state,JSON.stringify(job));
  assert.deepEqual(opened,[cwd,cwd]);
  const post=(extra={})=>fetch(url+'/api/worktrees/sample/reclaim',{
    method:'POST',headers:{...headers,Origin:url,'X-Tree-Preview':row.key,...extra}
  });
  assert.equal((await post({Origin:'https://example.invalid'})).status,403);
  assert.equal((await post({'X-Tree-Preview':''})).status,403);
  writeFileSync(join(cwd,'edit'),'modified after preview');
  assert.equal((await post()).status,409);
  assert.equal(readFileSync(join(cwd,'edit'),'utf8'),'modified after preview');
  writeFileSync(join(cwd,'edit'),'after');
  assert.equal((await post()).status,200);
  assert(!existsSync(cwd));
  assert.equal((await post()).status,409);
  const [removed]=await scan();
  assert.equal(removed.state,'removed');
  assert.equal(removed.canOpen,false);
  assert.equal((await open()).status,404);
  assert.equal(opened.length,2);
  assert.equal(removed.commit,head);
  assert.equal(removed.bytes,row.bytes);
  assert.equal(JSON.parse(readFileSync(join(dir,'round-1.json'))).treeCommit,head);
  assert.equal(git('status','--porcelain'),'');
});
