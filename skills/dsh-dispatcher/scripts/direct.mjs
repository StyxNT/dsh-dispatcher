import {createHash} from 'node:crypto';
import {lstatSync,readlinkSync,realpathSync,writeFileSync,unlinkSync} from 'node:fs';
import {join,relative} from 'node:path';

const hash=value=>createHash('sha256').update(value).digest('hex');
const allowed=(j,f)=>j.scope.some(s=>f===s||f.startsWith(s+'/'));

// One direct writer per checkout and dispatcher home. Leave orphan locks for
// manual inspection because a child process can outlive its supervisor.
export function acquireWriter(home,j){
  const key=process.platform==='win32'?j.repo.toLowerCase():j.repo;
  const lock=join(home,'writer-'+hash(key)+'.lock');
  try {writeFileSync(lock,JSON.stringify({id:j.id,pid:process.pid}),{flag:'wx',mode:0o600});}
  catch(e){
    if(e.code==='EEXIST')throw Error('Direct writer locked. Check active jobs and orphan processes before removing '+lock);
    throw e;
  }
  return ()=>unlinkSync(lock);
}

// Fingerprint Git-visible changes without copying user content to task logs.
// Include staged-only changes and both sides of renames. Hash keys for privacy.
export function snapshot(j,git){
  const cwd=j.repo;
  if(relative(cwd,j.cwd)||relative(cwd,realpathSync(cwd))||
     relative(cwd,realpathSync(git(cwd,'rev-parse','--show-toplevel'))))throw Error('Workspace moved');
  if(git(cwd,'rev-parse','HEAD')!==j.base)throw Error('Workspace HEAD changed. Review manually.');
  const branch=git(cwd,'branch','--show-current');
  const index=hash(git(cwd,'diff','--cached','--raw','--no-abbrev','--no-renames','-z','HEAD','--'));
  const rows=git(cwd,'status','--porcelain=v1','--no-renames','--untracked-files=all','-z').split('\0').filter(Boolean);
  const files=new Map();
  for(const row of rows){
    const f=row.slice(3),file=join(cwd,f);
    const st=lstatSync(file,{bigint:true,throwIfNoEntry:false});
    const stamp=st?[st.mode,st.ino,st.size,st.mtimeNs,st.ctimeNs,st.isSymbolicLink()?readlinkSync(file):''].join(':'):'missing';
    files.set(f,hash(row+':'+stamp));
  }
  const scoped=hash(JSON.stringify([...files].filter(([f])=>allowed(j,f))));
  return {branch,index,files,scoped};
}

export function verifyDirect(j,before,after){
  j.files=[...new Set([...before.files.keys(),...after.files.keys()])]
    .filter(f=>before.files.get(f)!==after.files.get(f));
  j.outside=j.files.filter(f=>!allowed(j,f));
  if(before.branch!==after.branch||before.index!==after.index)
    throw Error('Workspace branch or index changed. Review manually.');
  if(j.outside.length)throw Error('Out-of-scope changes require manual review');
}
