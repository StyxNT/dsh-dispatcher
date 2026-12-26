import {existsSync,lstatSync,readdirSync,realpathSync} from 'node:fs';
import {basename,dirname,isAbsolute,join,relative} from 'node:path';
import {json,locked} from './lifecycle.mjs';
import {validId} from './observe.mjs';
import {sanitizeText} from './dialogue.mjs';
import {treeBytes,inspectTree,previewKey,reclaim} from './cleanup.mjs';

function task(dir,id){
  if(!validId(id)||relative(dir,realpathSync(dir)))throw Error('Unexpected task path');
  const file=join(dir,'state.json');
  if(!lstatSync(file).isFile())throw Error('Unexpected state');
  const j=json(file);
  if(j.id!==id||!Number.isSafeInteger(j.attempt)||j.attempt<1)throw Error('Invalid task');
  return j;
}

// Derive the only launch target from the trusted task root. Never launch a
// path supplied by the browser, the task record, or the .git pointer.
function managedTree(dir,j){
  const tree=join(dir,'tree');
  if(!j.base||j.treeState==='removed'||(j.workMode!=null&&j.workMode!=='worktree')||
     !isAbsolute(tree)||!isAbsolute(j.cwd)||!relative(j.repo,tree)||
     (process.platform==='win32'&&!/^[A-Za-z]:/.test(tree))||
     !lstatSync(tree).isDirectory()||relative(tree,realpathSync(tree))||
     !lstatSync(join(tree,'.git')).isFile())return;
  if(relative(j.cwd,tree)){
    // Before the rename, tasks used a sibling home now linked to this one.
    const home=dirname(dirname(dir));
    const old=join(dirname(home),'agent-dispatcher','tasks',j.id,'tree');
    if(j.workMode!=null||basename(home)!=='dsh-dispatcher'||relative(j.cwd,old)||
       relative(tree,realpathSync(old)))return;
  }
  return tree;
}

export function treeDirectory(root,id){
  if(!validId(id))return;
  const dir=join(root,id);
  return managedTree(dir,task(dir,id));
}

export function inventory(root,autoOnly=false){
  const rows=[];
  if(!existsSync(root))return rows;
  for(const entry of readdirSync(root,{withFileTypes:true})){
    const id=entry.name;
    if(!entry.isDirectory()||!validId(id))continue;
    const dir=join(root,id),tree=join(dir,'tree');
    try{
      const j=task(dir,id);
      if(!j.base||j.workMode==='direct'||(!j.workMode&&j.cwd===j.repo))continue;
      if(autoOnly&&(j.requestedWorkMode!=='auto'||j.workMode!=='worktree'||j.status!=='reported'||
         j.review!=='accept'||j.archived||j.treeState!=='changes'||relative(j.repo,realpathSync('.'))))continue;
      const removed=j.treeState==='removed';
      const proof=existsSync(join(dir,'running.lock'))?{state:'busy'}:
        !removed&&!existsSync(tree)?{state:'missing'}:inspectTree(dir,j);
      if(autoOnly&&proof.state!=='integrated')continue;
      let bytes=removed&&Number.isSafeInteger(j.treeBytes)?j.treeBytes:null;
      if(!removed&&!autoOnly&&existsSync(tree)){
        try{bytes=treeBytes(tree);}catch{proof.state='check_failed';}
      }
      let canOpen=false;
      if(!removed&&!autoOnly){
        try{canOpen=!!managedTree(dir,j);}catch{/* Missing or inaccessible checkout. */}
      }
      const commit=proof.commit||j.treeCommit;
      rows.push({id,attempt:j.attempt,title:sanitizeText(j.title||id).slice(0,90),
        project:sanitizeText(basename(j.repo)).slice(0,80),bytes,state:proof.state,canOpen,
        commit:typeof commit==='string'&&/^[0-9a-f]{40,64}$/.test(commit)?commit:undefined,
        key:previewKey(j,proof)});
    }catch{
      if(!autoOnly&&existsSync(tree))rows.push({id,title:id,state:'check_failed',bytes:null});
    }
  }
  return rows;
}

export function applyPreview(root,id,key,save){
  if(!validId(id)||typeof key!=='string'||!/^[a-f0-9]{64}$/.test(key))throw Error('Expected a preview key');
  const dir=join(root,id);
  if(relative(dir,realpathSync(dir)))throw Error('Unexpected task directory');
  return locked(dir,()=>{
    const j=task(dir,id);
    const state=reclaim(dir,j,true,key);
    if(state==='removed'){
      j.treeState=state;
      save(join(dir,'round-'+j.attempt+'.json'),j);
      save(join(dir,'state.json'),j);
    }
    return {id,state};
  });
}
