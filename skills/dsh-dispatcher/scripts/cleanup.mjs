import {join,relative} from 'node:path';
import {existsSync,lstatSync,readdirSync,realpathSync,unlinkSync} from 'node:fs';
import {git} from './changes.mjs';

// The dispatcher's task lock must be held. Never remove by filesystem path
// alone or use --force. A review must not delete the evidence it relies on.
function checkTree(dir,job){
  const tree=join(dir,'tree');
  if(relative(realpathSync(dir),dir)||!job.base||job.workMode!=='worktree'||relative(job.cwd,tree)||relative(realpathSync(tree),tree)||
     !lstatSync(join(tree,'.git')).isFile()||relative(realpathSync(job.repo),job.repo)||
     relative(realpathSync(git(tree,'rev-parse','--show-toplevel')),tree)||
     relative(realpathSync(git(tree,'rev-parse','--path-format=absolute','--git-common-dir')),
              realpathSync(git(job.repo,'rev-parse','--path-format=absolute','--git-common-dir')))||
     git(tree,'rev-parse','HEAD')!==job.base||git(tree,'branch','--show-current'))
    return 'identity_changed';
  const admin=git(tree,'rev-parse','--absolute-git-dir');
  if(['locked','index.lock','MERGE_HEAD','REBASE_HEAD','rebase-apply','rebase-merge','sequencer','CHERRY_PICK_HEAD','REVERT_HEAD','BISECT_START']
    .some(f=>existsSync(join(admin,f))))return 'busy';
  if(git(tree,'ls-files','-v','--stage','-z').split('\0').some(row=>row&&!/^H 100(644|755) /.test(row)))
    return 'special_index';
  if(git(tree,'-c','core.fsmonitor=false','status','--porcelain','--ignored','--untracked-files=all','--ignore-submodules=none'))
    return 'changes';
  return null;
}

export function reclaim(dir,job,apply){
  if(job.status!=='reported'||job.review!=='accept'||job.workMode!=='worktree'||job.outside?.length)
    return 'ineligible';
  if(job.treeState==='removed')return 'removed';
  try{
    const reason=checkTree(dir,job);
    if(reason)return reason;
    if(!apply)return 'ready';
    git(job.repo,'worktree','remove','--',join(dir,'tree'));
    return 'removed';
  }catch{return 'check_failed';}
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
  if(worktree&&!['ready','removed'].includes(reclaim(dir,job,apply)))
    throw Error('Only a clean original detached worktree is eligible. Keep and review the files.');
  if(apply)for(const file of files)unlinkSync(join(dir,file));
  return {id:job.id,apply,files,worktree};
}
