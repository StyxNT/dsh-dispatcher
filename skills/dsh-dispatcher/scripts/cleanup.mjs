import {join,relative} from 'node:path';
import {existsSync,lstatSync,readdirSync,realpathSync,unlinkSync,readFileSync,mkdtempSync,renameSync,rmdirSync,copyFileSync,constants,writeFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {git} from './changes.mjs';
import {inScope,protectedPath} from './baseline.mjs';

const status=tree=>git(tree,'-c','core.fsmonitor=false','status','--porcelain=v1','-z','--ignored','--untracked-files=all','--ignore-submodules=none');
const same=(a,b)=>relative(realpathSync(a),realpathSync(b))==='';
const oid=s=>typeof s==='string'&&/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(s);

// Count file lengths, never follow directory links or traverse the shared Git directory.
export function treeBytes(tree){
  let total=0;
  function walk(dir){
    for(const item of readdirSync(dir,{withFileTypes:true})){
      const path=join(dir,item.name);
      if(item.isDirectory())walk(path);
      else if(item.isFile())total+=lstatSync(path).size;
    }
  }
  if(!lstatSync(tree).isDirectory()||relative(realpathSync(tree),tree))throw Error('Unexpected tree');
  walk(tree);
  return total;
}

function checkTree(dir,job){
  const tree=join(dir,'tree');
  if(relative(realpathSync(dir),dir)||!oid(job.base)||job.workMode!=='worktree'||relative(job.cwd,tree)||relative(realpathSync(tree),tree)||
     !lstatSync(join(tree,'.git')).isFile()||relative(realpathSync(job.repo),job.repo)||
     relative(realpathSync(git(tree,'rev-parse','--show-toplevel')),tree)||
     !same(git(tree,'rev-parse','--path-format=absolute','--git-common-dir'),git(job.repo,'rev-parse','--path-format=absolute','--git-common-dir'))||
     git(tree,'rev-parse','HEAD')!==job.base||git(tree,'branch','--show-current'))
    return 'identity_changed';
  const admin=git(tree,'rev-parse','--absolute-git-dir');
  if(!same(readFileSync(join(admin,'gitdir'),'utf8').trim(),join(tree,'.git')))return 'identity_changed';
  if(['locked','index.lock','MERGE_HEAD','REBASE_HEAD','rebase-apply','rebase-merge','sequencer','CHERRY_PICK_HEAD','REVERT_HEAD','BISECT_START']
    .some(f=>existsSync(join(admin,f))))return 'busy';
  if(git(tree,'ls-files','-v','--stage','-z').split('\0').some(row=>row&&!/^H 100(644|755) /.test(row)))
    return 'special_index';
  return null;
}

function blobMatches(tree,file,sha,mode,repo=tree){
  const path=join(tree,file);
  const st=lstatSync(path);
  return st.isFile()&&st.nlink===1&&relative(path,realpathSync(path))===''&&
    (process.platform==='win32'||Boolean(st.mode&0o111)===(mode==='100755'))&&
    git(repo,'hash-object','--no-filters','--',path)===sha;
}

// Prove all reported changes at a single durable commit. No clean filters,
// path guessing, patch similarity or uncommitted copies count as integration.
function integrated(job,records){
  const {repo,cwd:tree,files}=job;
  if(!Array.isArray(files)||!files.length||files.length!==records.length||new Set(files).size!==files.length)return;
  const changes=[];
  for(const row of records){
    const file=row.slice(3),kind=row.slice(0,2);
    if(![' M',' D','??'].includes(kind)||!files.includes(file)||!inScope(job,file)||protectedPath.test(file)||
       file.includes('\uFFFD')||file.includes('\\')||file.split('/').some(p=>!p||p==='.'||p==='..'))return;
    changes.push({file,kind});
  }
  if(new Set(changes.map(c=>c.file)).size!==files.length)return;
  const branches=git(repo,'for-each-ref','--format=%(refname)','refs/heads/main','refs/heads/master').split('\n');
  const branch=branches.includes('refs/heads/main')?'main':'master';
  if(git(repo,'branch','--show-current')!==branch||!same(repo,git(repo,'rev-parse','--show-toplevel')))return;
  const commit=git(repo,'rev-parse','refs/heads/'+branch);
  if(!oid(commit)||commit===job.base||git(repo,'merge-base',commit,job.base)!==job.base)return;
  const entries=new Map();
  for(const row of git(repo,'--literal-pathspecs','ls-tree','-rz',commit,'--',...files).split('\0').filter(Boolean)){
    const i=row.indexOf('\t');
    entries.set(row.slice(i+1),row.slice(0,i).split(' '));
  }
  for(const change of changes){
    const {file,kind}=change;
    if(kind===' D'){
      if(lstatSync(join(tree,file),{throwIfNoEntry:false})||entries.has(file)||[...entries.keys()].some(p=>p.startsWith(file+'/')))return;
      continue;
    }
    const [mode,type,sha]=entries.get(file)||[];
    if(!['100644','100755'].includes(mode)||type!=='blob'||!blobMatches(tree,file,sha,mode))return;
    Object.assign(change,{mode,sha});
  }
  return {commit,changes,branch};
}

export function inspectTree(dir,job){
  if(job.treeState==='removed')return {state:'removed'};
  if(job.workMode==null)return {state:'legacy'};
  if(job.status!=='reported'||job.review!=='accept'||job.workMode!=='worktree'||job.outside?.length)
    return {state:'ineligible'};
  try{
    if(readdirSync(dir).some(f=>f.startsWith('recovery-')))return {state:'recovery'};
    const reason=checkTree(dir,job);
    if(reason)return {state:reason};
    const rows=status(job.cwd).split('\0').filter(Boolean);
    if(!rows.length)return {state:'ready'};
    const proof=integrated(job,rows);
    return proof?{state:'integrated',...proof}:{state:'changes'};
  }catch{return {state:'check_failed'};}
}

export function previewKey(job,proof){
  if(!['ready','integrated'].includes(proof.state))return;
  return createHash('sha256').update(JSON.stringify([job.id,job.attempt,job.started,job.reviewedAt,job.archived,job.requestedWorkMode,job.repo,job.cwd,job.base,proof])).digest('hex');
}

// Keep originals outside the tree until non-forced Git removal succeeds.
// checkout-index only populates absent tracked files, never overwrites edits.
function removeIntegrated(dir,job,proof){
  const tree=job.cwd;
  const hold=mkdtempSync(join(dir,'recovery-')),moved=[];
  let removed=false;
  try{
    writeFileSync(join(hold,'manifest.json'),JSON.stringify({commit:proof.commit,files:proof.changes.filter(c=>c.kind!==' D'),deleted:proof.changes.filter(c=>c.kind===' D')}),{mode:0o600,flag:'wx'});
    for(const change of proof.changes){
      if(change.kind===' D')continue;
      const source=join(tree,change.file),name=String(moved.length);
      renameSync(source,join(hold,name));
      moved.push({...change,source,name});
      if(!blobMatches(hold,name,change.sha,change.mode,job.repo))throw Error('Changed during cleanup');
    }
    const tracked=proof.changes.filter(c=>c.kind!=='??').map(c=>c.file);
    if(tracked.length)git(tree,'--literal-pathspecs','checkout-index','--',...tracked);
    if(checkTree(dir,job)||status(tree)||git(job.repo,'rev-parse','refs/heads/'+proof.branch)!==proof.commit)
      throw Error('Recheck failed');
    git(job.repo,'worktree','remove','--',tree);
    removed=true;
  }finally{
    for(const {source,name,sha,mode} of moved){
      const saved=join(hold,name);
      if(!removed){
        // If a file already exists, keep the original for manual recovery.
        try{copyFileSync(saved,source,constants.COPYFILE_EXCL);}catch{continue;}
      }
      if(blobMatches(hold,name,sha,mode,job.repo))unlinkSync(saved);
    }
    if(readdirSync(hold).length===1&&existsSync(join(hold,'manifest.json'))){
      unlinkSync(join(hold,'manifest.json'));
      rmdirSync(hold);
    }
  }
}

// Caller holds running.lock. Always re-read the live checkout before applying.
export function reclaim(dir,job,apply,expected){
  const proof=inspectTree(dir,job);
  if(expected&&previewKey(job,proof)!==expected)return 'stale';
  if(!apply||!['ready','integrated'].includes(proof.state))return proof.state;
  try{
    const bytes=treeBytes(job.cwd);
    if(proof.commit)removeIntegrated(dir,job,proof);
    else if(proof.state==='ready'&&inspectTree(dir,job).state!=='ready')return 'stale';
    else git(job.repo,'worktree','remove','--',job.cwd);
    Object.assign(job,{treeCommit:proof.commit,treeBytes:bytes,treeRemovedAt:new Date().toISOString()});
    return 'removed';
  }catch{
    return readdirSync(dir).some(f=>f.startsWith('recovery-'))?'recovery':'check_failed';
  }
}

// Explicit history cleanup remains separate from worktree reclamation.
export function cleanup(dir,job,flags){
  if(flags.some(f=>!['--apply','--worktree'].includes(f))||new Set(flags).size!==flags.length)
    throw Error('cleanup ID [--worktree] [--apply]');
  if(!job.archived||job.review!=='accept'||job.status!=='reported')
    throw Error('Only accepted archived tasks can be cleaned');
  if(relative(realpathSync(dir),dir))throw Error('Unexpected task directory');
  const apply=flags.includes('--apply'),worktree=flags.includes('--worktree');
  const files=readdirSync(dir,{withFileTypes:true}).filter(f=>f.isFile()&&
    /^(?:activity|preview|request)-[1-9]\d*\.json$/.test(f.name)).map(f=>f.name);
  if(worktree&&job.treeState!=='removed'){
    const proof=inspectTree(dir,job);
    if(proof.state!=='ready'||(apply&&reclaim(dir,job,true,previewKey(job,proof))!=='removed'))
      throw Error('Only a clean original detached worktree is eligible. Keep and review the files.');
    if(apply)job.treeState='removed';
  }
  if(apply)for(const file of files)unlinkSync(join(dir,file));
  return {id:job.id,apply,files,worktree};
}
