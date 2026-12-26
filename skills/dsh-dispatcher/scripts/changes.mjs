import {relative,isAbsolute} from 'node:path';
import {inScope} from './baseline.mjs';
import {execFileSync} from 'node:child_process';

export function git(cwd,...args){
  const env={...process.env};
  for(const key of Object.keys(env))if(/^GIT_/i.test(key))delete env[key];
  env.GIT_OPTIONAL_LOCKS='0';
  return execFileSync('git',['-c','core.quotePath=false',...args],{
    cwd,windowsHide:true,stdio:['ignore','pipe','pipe'],encoding:'utf8',env,maxBuffer:16*1024*1024
  }).trimEnd();
}
export function inside(dir,file){
  const p=relative(dir,file);
  return !isAbsolute(p)&&p!=='..'&&!p.startsWith('../')&&!p.startsWith('..\\');
}
export function inspect(j){
  if(!j.base)return;
  if(git(j.cwd,'rev-parse','HEAD')!==j.base||git(j.cwd,'branch','--show-current')||
      git(j.cwd,'diff','--cached','--name-only'))throw Error('Worktree HEAD, branch or index changed. Review manually.');
  const changed=git(j.cwd,'diff','--no-renames','--name-only','-z','HEAD','--');
  const added=git(j.cwd,'ls-files','--others','--exclude-standard','-z');
  j.files=[...new Set((changed+added).split('\0').filter(Boolean))];
  j.outside=j.files.filter(f=>!inScope(j,f));
  if(j.outside.length)throw Error('Out-of-scope changes require manual review');
}
