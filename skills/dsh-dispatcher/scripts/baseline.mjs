import {lstatSync,readFileSync,realpathSync,existsSync} from 'node:fs';
import {relative,join,isAbsolute} from 'node:path';
import {createHash} from 'node:crypto';
import {sanitizeText} from './dialogue.mjs';

export const protectedPath = /(?:^|[\\/])(?:\.env(?:\.|$)|\.git(?:[\\/]|$)|\.ssh|\.aws|\.npmrc|\.netrc|id_rsa)|credential|password|secret|token|api[-_]?key|\.(?:pfx|p12|pem|key|keystore|sqlite|db|kdbx|jks)$/i;
const normalized=f=>process.platform==='win32'?f.toLowerCase():f;
export function inScope(j,file){
  const f=normalized(file);
  return j.scope.some(s=>f===normalized(s)||f.startsWith(normalized(s)+'/'));
}
export function signature(j,snapshot){
  const {branch,index,scoped}=snapshot;
  return createHash('sha256').update(JSON.stringify([j.repo,j.base,branch,index,j.scope,scoped])).digest('hex');
}
export function conflicts(j,snapshot){
  return [...snapshot.files.keys()].filter(f=>inScope(j,f));
}
export function prepare(j,snapshot){
  const overlap=conflicts(j,snapshot);
  if(!overlap.length && !j.baseline)return;
  if(j.baseline!==signature(j,snapshot))throw Object.assign(
    Error('Workspace conflict: review changes inside scope with plan before writing. No assignment sent.'),
    {errorCode:'WORKSPACE_CONFLICT',nextAction:'review_workspace'});
}
export function backups(j,before){
  let remaining=2_000_000;
  const saved=[];
  for(const f of conflicts(j,before)){
    const path=join(j.cwd,f);
    if(!existsSync(path))continue;
    const st=lstatSync(path),rel=relative(j.cwd,realpathSync(path));
    if(protectedPath.test(f)||!st.isFile()||st.nlink!==1||st.size>96000||st.size>remaining||
       rel.startsWith('..')||isAbsolute(rel)||relative(path,realpathSync(path))!=='')
      throw Error('Cannot safely save this baseline. Review the scoped files.');
    const bytes=readFileSync(path);
    const text=bytes.toString('utf8');
    if(text.includes('\0')||!Buffer.from(text).equals(bytes)||sanitizeText(text)!==text||
       /private key|authorization|cookie|password|secret|api[_-]?key|token\s*[:=]/i.test(text))
      throw Error('Cannot safely save this baseline. Only non-sensitive text is supported.');
    remaining-=bytes.length;
    saved.push({file:f,text});
  }
  return saved;
}
export function writerLock(home,repo){
  const key=process.platform==='win32'?repo.toLowerCase():repo;
  return join(home,'writer-'+createHash('sha256').update(key).digest('hex')+'.lock');
}
