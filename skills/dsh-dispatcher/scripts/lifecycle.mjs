import {existsSync,readFileSync,readdirSync,writeFileSync,unlinkSync} from 'node:fs';
import {join} from 'node:path';
import {sanitizeText} from './dialogue.mjs';
import {validId} from './observe.mjs';
import {parentView,hostThread} from './parent.mjs';

export const json=path=>JSON.parse(readFileSync(path,'utf8').replace(/^\uFEFF/,''));
export function summary({answer,reviewHistory,...rest}){return rest;}
export function current(job){
  if(job.status==='running'){
    try{process.kill(job.pid,0);}
    catch(e){if(e.code==='ESRCH')job.status='interrupted';}
  }
  return job;
}
export const readStatus=file=>summary(current(json(file)));
function latestEvent(event){
  if(!event)return;
  const {tool,detail,status,at,output}=event;
  return {tool,detail,status,at,output:output?.slice(0,140)};
}
export function brief(j){
  const {id,attempt,status,review,tools,tokens,errorCode,reviewTokens,roundKind,warnings}=j;
  const elapsed=Math.max(0,Math.floor(((j.finished?Date.parse(j.finished):Date.now())-Date.parse(j.started))/1000));
  return {id,attempt,status,review,roundKind,workMode:j.workMode,requestedWorkMode:j.requestedWorkMode,workModeReason:j.workModeReason,treeState:j.treeState,treeCommit:j.treeCommit,tools,tokens,reviewTokens,errorCode,
    elapsed:status==='interrupted'?null:elapsed,latest:latestEvent(j.events?.at(-1)),
    pending:status==='running'?j.approvals?.filter(a=>a.outcome==='pending'&&['lead','user'].includes(a.stage)).length:0,
    changed:j.files?.length,flags:j.audit?.flags,warnings};
}
export function listJobs(root,threadOnly){
  const thread=threadOnly?hostThread():null;
  if(threadOnly&&!thread)throw Error('Missing host thread ID. Supply explicit IDs.');
  if(!existsSync(root))return [];
  const jobs=[];
  for(const d of readdirSync(root,{withFileTypes:true})){
    if(!d.isDirectory()||!validId(d.name))continue;
    const dir=join(root,d.name),file=join(dir,'state.json');
    if(!existsSync(file))continue;
    if(threadOnly&&parentView(dir).parentId!==thread.key)continue;
    const j=readStatus(file);
    if(j.id!==d.name)throw Error('Task ID mismatch');
    if(!threadOnly||(!j.archived&&j.review!=='accept'))jobs.push(j);
  }
  return jobs;
}
export function locked(dir,fn){
  const lock=join(dir,'running.lock');
  writeFileSync(lock,String(process.pid),{flag:'wx',mode:0o600});
  try{return fn();}finally{unlinkSync(lock);}
}
export function recordReview(job,args,input){
  const [verdict,opt,n,...flags]=args;
  if(!['accept','revise'].includes(verdict)||opt!=='--attempt'||n!==String(job.attempt)||
     !Number.isSafeInteger(job.attempt)||job.attempt<1||
     !flags.every(f=>['--correct','--evidence','--failed'].includes(f))||new Set(flags).size!==flags.length)
    throw Error('review ID accept|revise --attempt N [--failed] [--evidence] [--correct] requires the current attempt');
  const failed=flags.includes('--failed');
  if(job.archived||job.status!==(failed?'failed':'reported'))
    throw Error('Review requires an unarchived reported task, or --failed --evidence for a failed task');
  if(!failed&&job.review===verdict)return false;
  if(job.review&&job.review!==verdict&&!flags.includes('--correct'))throw Error('Already reviewed. Use --correct --evidence to append a correction.');
  const details=flags.includes('--evidence')?JSON.parse(input()):{};
  if(!details||typeof details!=='object'||Array.isArray(details)||Object.keys(details).some(k=>!['reason','evidence'].includes(k))||
     Object.values(details).some(v=>typeof v!=='string'||!v.trim()||v.length>2000)||
     (job.review&&!details.reason))throw Error('Expected reason and optional evidence. Correction needs a reason.');
  if(failed&&(!details.reason||!details.evidence))throw Error('Failed task review requires both reason and evidence');
  if(job.review===verdict)return false;
  const history=job.reviewHistory??(job.review?[{attempt:job.attempt,verdict:job.review,at:job.reviewedAt}]:[]);
  const entry={attempt:job.attempt,verdict,at:new Date().toISOString()};
  if(failed)entry.status='failed';
  if(job.retention!=='metadata')for(const [key,v] of Object.entries(details))entry[key]=sanitizeText(v);
  history.push(entry);
  Object.assign(job,{reviewHistory:history,review:verdict,reviewedAt:entry.at});
  return true;
}
export function resumeKind(prev){
  if(prev.archived)throw Error('Restore the archived task first.');
  if(prev.status==='reported'){
    if(!['accept','revise'].includes(prev.review))throw Error('Review the reported attempt before resume.');
    return prev.review==='accept'?'continue':'rework';
  }
  if(!['cancelled','timeout','failed'].includes(prev.status))throw Error('No resumable session');
  return 'retry';
}
