import {join,relative} from 'node:path';
import {lstatSync,readdirSync,realpathSync,unlinkSync} from 'node:fs';
import {git} from './changes.mjs';

// Retain the records, review history and checkpoints. A worktree is only
// removable on explicit request when Git confirms a clean detached baseline.
export function cleanup(dir,job,flags){
  if(flags.some(f=>!['--apply','--worktree'].includes(f))||new Set(flags).size!==flags.length)
    throw Error('cleanup ID [--worktree] [--apply]');
  if(!job.archived||job.review!=='accept'||job.status!=='reported')
    throw Error('Only accepted archived tasks can be cleaned');
  if(relative(realpathSync(dir),dir))throw Error('Unexpected task directory');
  const apply=flags.includes('--apply'),worktree=flags.includes('--worktree');
  const files=readdirSync(dir,{withFileTypes:true}).filter(f=>f.isFile()&&
    /^(?:activity|preview|request)-[1-9]\d*\.json$/.test(f.name)).map(f=>f.name);
  if(worktree){
    const tree=join(dir,'tree');
    if(!job.base||job.workMode==='direct'||relative(job.cwd,tree)||relative(realpathSync(tree),tree)||
       !lstatSync(join(tree,'.git')).isFile()||relative(realpathSync(job.repo),job.repo)||
       relative(realpathSync(git(tree,'rev-parse','--show-toplevel')),tree)||
       git(tree,'rev-parse','HEAD')!==job.base||git(tree,'branch','--show-current')||
       git(tree,'status','--porcelain','--ignored','--untracked-files=all'))
      throw Error('Only a clean original detached worktree is eligible. Keep and review the files.');
    if(apply)git(job.repo,'worktree','remove','--',tree);
  }
  if(apply)for(const file of files)unlinkSync(join(dir,file));
  return {id:job.id,apply,files,worktree};
}
