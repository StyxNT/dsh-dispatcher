import {existsSync} from 'node:fs';
import {join} from 'node:path';
import {approvalsCommand} from './approvals.mjs';
import {watchUntil} from './watch.mjs';

import {validWarning} from './budget.mjs';
const terminal = new Map([
  ['reported','completed'], ['failed','failed'], ['timeout','timeout'],
  ['cancelled','cancelled'], ['interrupted','interrupted']
]);
export const validId = s => typeof s==='string' && /^[a-z0-9][a-z0-9_-]{0,63}$/i.test(s)
  && !/^(?:con|aux|prn|nul|com\d|lpt\d)$/i.test(s);
const count = n => Number.isSafeInteger(n) && n>=0;

// Consumer-owned vector. No global "read" bit and no clock ordering across workers.
function decode(token) {
  if(token===undefined)return new Map();
  try {
    if(token.length>16384 || !/^[\w-]+$/.test(token))throw Error();
    const data=Buffer.from(token,'base64url');
    if(data.toString('base64url')!==token)throw Error();
    const decoded=JSON.parse(data);
    if(!Array.isArray(decoded)||decoded.length!==2)throw Error();
    const [version,rows]=decoded;
    if(![1,2].includes(version) || !Array.isArray(rows) || rows.length>64)throw Error();
    const result=new Map();
    for(const row of rows) {
      if(!Array.isArray(row)||row.length!==(version===1?4:5))throw Error();
      const [id,attempt,notice,status,warn=0]=row;
      if(!count(warn)||warn>4)throw Error();
      if(!validId(id)||result.has(id)||!count(attempt)||!count(notice)||
          !(status==='running'||terminal.has(status)))throw Error();
      result.set(id,{attempt,notice,status,warn});
    }
    return result;
  } catch { throw Error('Invalid event cursor'); }
}

function parse(op,args,empty) {
  const ids=[], flags=new Set();
  let seconds=60, cursor;
  for(let i=0;i<args.length;i++){
    const arg=args[i];
    if(validId(arg)){ ids.push(arg); continue; }
    if(flags.has(arg))throw Error('Duplicate event option');
    flags.add(arg);
    if(arg==='--any')continue;
    if(arg==='--cursor' && args[i+1]) { cursor=args[++i]; continue; }
    if(op==='wait' && arg==='--timeout' && /^\d{1,4}$/.test(args[i+1]) && +args[i+1]<=3600) {
      seconds=Number(args[++i]); continue;
    }
    throw Error('Invalid event option or task ID');
  }
  if((!ids.length&&!empty) || ids.length>64 || new Set(ids).size!==ids.length || (ids.length>1&&!flags.has('--any')))
    throw Error('Supply one task ID or --any with 1–64 unique IDs');
  return {ids,previous:decode(cursor),timeoutMs:seconds*1000};
}

export async function observe(op,args,root,readStatus,empty=false) {
  const {ids,previous,timeoutMs}=parse(op,args,empty);
  const dirs=ids.map(id=>join(root,id));
  let last;
  function probe(){
    const urgent=[], warnings=[], ended=[], active=[], marks=[];
    for(const [i,id] of ids.entries()){
      const dir=dirs[i];
      let job;
      try { job=readStatus(join(dir,'state.json')); }
      catch { throw Error('Task not found or unreadable: '+id); }
      const {attempt,status}=job;
      if(job.id!==id || !count(attempt) || (!terminal.has(status)&&status!=='running'))
        throw Error('Invalid task state: '+id);
      const prior=previous.get(id);
      const seen=prior?.attempt===attempt ? prior : null;
      const notice=job.historyVersion??0;
      if(!count(notice))throw Error('Invalid approval counter');
      const alerts=Array.isArray(job.warnings)?job.warnings.filter(validWarning).slice(0,4):[];
      marks.push([id,attempt,notice,status,alerts.length]);
      if(!existsSync(join(dir,'cancel')))for(const key of alerts.slice(seen?.warn??0))
        warnings.push({task:id,attempt,type:'budget_warning',key});
      if(status!=='running'){
        if(seen?.status!==status)ended.push({task:id,attempt,type:terminal.get(status),status});
        continue;
      }
      active.push(id);
      if(existsSync(join(dir,'cancel')))continue;
      for(const row of approvalsCommand(dir,job,[])){
        // Workers predating notice numbers can repeat a reminder after a journal update.
        if(seen && (row.notice??notice)<=seen.notice)continue;
        urgent.push({task:id,attempt,type:'approval_required',stage:row.stage,
          requestId:row.id,risk:row.risk,expires:row.expires,...(row.native?{native:true,target:row.target}:{})});
      }
    }
    urgent.sort((a,b)=>Date.parse(a.expires)-Date.parse(b.expires));
    const events=[...urgent,...ended,...warnings];
    const cursor=Buffer.from(JSON.stringify([2,marks])).toString('base64url');
    last={events,cursor,active,reason:events.length?'events':active.length?'idle':'settled'};
    return events.length || !active.length ? last : null;
  }
  if(op==='events'){ probe(); return last; }
  const ready=await watchUntil(dirs,probe,{timeoutMs});
  return ready??{...last,reason:'wait_timeout'};
}
