import {operationOf,reviewDetail} from './approval-detail.mjs';
import { join } from 'node:path';
import { appendFileSync, existsSync, readFileSync, writeFileSync, unlinkSync } from 'node:fs';
import { sanitizeText } from './dialogue.mjs';

// Unversioned jobs retain their original execution contract, including on resume.
import {supportsNative} from './compat.mjs';
export function usesNative(job) {
  return supportsNative(job.approval,job.approvalVersion);
}

const nativeTools=new Set(['write','edit','apply_patch','pwsh','bash']);
export function validEscalation(permission,tool,args) {
  const target=args?.sandbox_permissions;
  return nativeTools.has(tool) && ['read-only','workspace-write'].includes(permission) &&
    (target==='danger-full-access' || (target==='workspace-write' && permission==='read-only')) &&
    typeof args.justification==='string' && !!args.justification.trim();
}

const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
const verbs = {lead:['allow','deny','escalate'],user:['user-allow','user-deny']};
const pendingFile = (dir,id) => join(dir,'pending-'+id+'.json');
const replyFile = (dir,id,stage) => join(dir,'decision-'+id+'-'+stage);
const read = path => JSON.parse(readFileSync(path,'utf8'));
function remove(path) {
  try { unlinkSync(path); } catch (e) { if (e.code !== 'ENOENT') throw e; }
}

// CLI decisions are one-shot, scoped to the live call and stage. Exclusive
// creation selects one writer. Readers wait until the entire reply is present.
export function approvalsCommand(dir,job,args) {
  const [id,verb] = args;
  const live = job.status === 'running' && !existsSync(join(dir,'cancel'));
  const rows = live ? (job.approvals || []).filter(r=>r.outcome === 'pending' && r.risk !== 'high' &&
    uuid.test(r.id) && ['lead','user'].includes(r.stage)) : [];
  if (!args.length) return rows.flatMap(row=>{
    try {
      const p = read(pendingFile(dir,row.id));
      const native=!!row.target;
      const validRisk=['low','medium'].includes(p.risk);
      if (reviewable(p.action) && (native ? p.native===true : validRisk) && Date.parse(p.expires)>Date.now())
        return [{...row,...(native?{native:true,cwd:job.cwd,permission:job.permission}:{risk:p.risk}),action:p.action,expires:p.expires}];
    } catch (err) {
      // A completed call can remove its file before publishing the next state.
      // Other I/O failures must not silently consume an event cursor.
      if(err.code!=='ENOENT')throw Error('Cannot read pending approval. Retry with the previous cursor.');
    }
    return [];
  });
  const row = rows.find(r=>r.id===id);
  if (!row || args.length !== 2 || !verbs[row.stage].includes(verb) ||
      !(Date.parse(read(pendingFile(dir,id)).expires) > Date.now()))
    throw Error('No matching live approval at this stage');
  writeFileSync(replyFile(dir,id,row.stage),verb+'\n',{flag:'wx',mode:0o600});
  return {id,submitted:verb};
}

// Only metadata enters state. The local journal may include bounded previews. An exact action, when safe
// to display, is visible via the local CLI only while awaiting a decision.
export function reviewable(action) {
  if (typeof action !== 'string' || !action || action.length>4096 ||
      /[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]|\.env\b|\.ssh\b|credential|private.key|authorization|password|secret|token(?!iz(?:er|ation)\b)|api[_-]?key|cookie|bearer\b/i.test(action)) return false;
  try {
    const args = JSON.parse(action,(key,value)=>{
      // Check decoded strings too. JSON escapes can hide terminal controls.
      const unsafe=/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/;
      if(unsafe.test(key)||(typeof value==='string' && unsafe.test(value)))throw Error('Unsafe control');
      return value;
    });
    return args && typeof args === 'object' && !Array.isArray(args) &&
      JSON.stringify(args) === action && sanitizeText(action) === action;
  } catch { return false; }
}

export function createApprovals({dir,job,publish,send,cancelled,now=Date.now,details=false}) {
  const previews=new WeakMap();
  function describe(row,action,verdict){
    if(!details)return;
    const op=reviewable(action)?operationOf(row.tool,action):undefined;
    previews.set(row,reviewDetail(op,verdict));
  }
  const modelBridge = usesNative(job) && job.approval!=='sandbox';
  const graded = modelBridge && job.approval==='graded';
  const seen = new Set(job.approvals.map(row=>row.id));
  const live = new Map();
  let failed=false,waitingSince=null;
  const stamp = () => new Date(now()).toISOString();
  // The short status list is a cache. Preserve every transition separately per
  // round before publishing state or letting the suspended call proceed.
  const journal = join(dir,'approval-history-'+job.attempt+'.jsonl');
  function record(row,event) {
    const {id,tool,stage,by,outcome,at,updated,risk,target} = row;
    const line = JSON.stringify({id,tool,stage,by,outcome,at,updated,risk,target,event,detail:previews.get(row)});
    previews.delete(row);
    appendFileSync(journal,line+'\n',{flag:job.historyVersion?'a':'wx',mode:0o600});
    job.historyVersion = (job.historyVersion || 0) + 1;
  }
  function close(row,outcome,by,reply=true,event=outcome) {
    if(outcome==='error')failed=true;
    live.delete(row.id);
    if(waitingSince!==null && ![...live.values()].some(c=>c.until!==undefined)){
      job.approvalWaitMs=(job.approvalWaitMs||0)+Math.max(0,now()-waitingSince);
      waitingSince=null;
    }
    if (row.stage !== 'auto') {
      remove(pendingFile(dir,row.id));
      remove(replyFile(dir,row.id,row.stage));
    }
    Object.assign(row,{stage:'closed',outcome,by,updated:stamp()});
    record(row,event);
    publish();
    if (reply) send({type:'decision',id:row.id,allow:outcome==='allowed' && !cancelled()});
  }
  function message(m) {
    if (!uuid.test(m?.id)) throw Error('Invalid approval identifier');
    const {id} = m;
    const native=job.approval==='sandbox';
    if(job.approval==='strict')throw Error('No approval channel in strict mode');
    if(m.type!=='withdraw' && (m.type==='native')!==native)throw Error('Approval channel mismatch');
    if (m.type === 'start' || m.type==='native') {
      if (seen.has(id) || live.size>=80) throw Error('Invalid approval start');
      seen.add(id);
      const row = {id,tool:/^[a-zA-Z][\w.-]{0,63}$/.test(m.tool)?m.tool:'tool',
        stage:'auto',by:'auto',outcome:'pending',at:stamp(),updated:stamp()};
      if (job.approvals.length>=80)
        job.approvals.splice(job.approvals.findIndex(r=>r.stage==='closed'),1);
      job.approvals.push(row);
      const call={row};
      live.set(id,call);
      if(native){
        Object.assign(row,{stage:'lead',by:'lead'});
        if(cancelled())return close(row,'cancelled','system');
        describe(row,m.action);
        return waitForLead(call,m);
      }
      if (modelBridge) {
        if (m.target!==undefined) {
          if (!reviewable(m.action)) return close(row,'rejected','system',true,'unsafe');
          const args=JSON.parse(m.action);
          if (m.target!==args.sandbox_permissions || !validEscalation(job.permission,row.tool,args))
            return close(row,'rejected','system',true,'blocked');
          row.target=m.target;
          call.action=m.action;
        } else if (graded) {
          if (!reviewable(m.action) || JSON.parse(m.action).sandbox_permissions!=null)
            return close(row,'rejected','system',true,'unsafe');
          call.action=m.action;
        } else if (job.approval==='tiered') {
          return close(row,'rejected','system',true,'blocked');
        }
      }
      record(row,'start');
      publish();
      return;
    }
    const call = live.get(id);
    if (m.type === 'withdraw') {
      if (call) close(call.row,'cancelled','system',false);
      return;
    }
    if (!call || m.type !== 'verdict' || call.row.stage !== 'auto') throw Error('Unexpected review verdict');
    const {row} = call;
    if (cancelled()) return close(row,'cancelled','system');
    if (Number.isSafeInteger(m.tokens) && m.tokens >= 0)
      job.reviewTokens=(job.reviewTokens??0)+m.tokens;
    if (!['low','medium','high'].includes(m.risk) || typeof m.hard !== 'boolean')
      return close(row,'error','system');
    row.risk=m.risk;
    describe(row,call.action??m.action,m);
    if (m.risk==='high')
      return close(row,'rejected','auto',true,'auto_deny');
    if (!['allow','deny'].includes(m.decision) || (m.risk==='low' && m.decision!=='allow'))
      return close(row,'error','system');
    if (modelBridge) {
      if (!reviewable(m.action)) return close(row,'rejected','system',true,'unsafe');
      if (call.action!==undefined ? call.action!==m.action : JSON.parse(m.action).sandbox_permissions!=null)
        return close(row,'rejected','system',true,'blocked');
    }
    // The v3 tiered policy covers one validated native invocation, including full access.
    // Never upgrade existing sessions on resume. A hard stop always wins.
    const fullAuto=job.approval==='tiered' && job.approvalVersion===3;
    if (!m.hard && (job.approval==='tiered'||graded) && m.decision==='allow' &&
        (row.target!=='danger-full-access'||fullAuto))
      return close(row,'allowed','auto',true,'auto_allow');
    row.updated=stamp();
    record(row,m.decision==='allow'?'auto_allow':'auto_ask');
    if (m.hard) return close(row,'rejected','system',true,'blocked');
    return waitForLead(call,m);
  }
  function waitForLead(call,m){
    const {row}=call, {id}=row;
    const native=job.approval==='sandbox' || !!row.target;
    if (!reviewable(m.action)) return close(row,'rejected','system',true,'unsafe');
    if(native){
      const args=JSON.parse(m.action);
      if(!validEscalation(job.permission,row.tool,args))
        return close(row,'rejected','system',true,'blocked');
      row.target=args.sandbox_permissions;
    }
    waitingSince??=now();
    call.until = Math.min(now()+1000*(job.approvalTimeout??300), Date.parse(job.started)+job.timeout*1000);
    const expires = new Date(call.until).toISOString();
    call.snapshot = JSON.stringify({action:m.action,...(native?{native:true}:{risk:m.risk}),expires});
    writeFileSync(pendingFile(dir,id),call.snapshot,{flag:'wx',mode:0o600});
    Object.assign(row,{stage:'lead',by:'lead',updated:stamp()});
    record(row,native?'native_ask':'lead_wait');
    row.notice=job.historyVersion;
    publish();
  }
  function poll() {
    for (const {row,until,snapshot} of live.values()) {
      if (cancelled()) return;
      if (row.stage==='auto') continue;
      if (now()>=until) { close(row,'expired','system'); continue; }
      const path = replyFile(dir,row.id,row.stage);
      if (!existsSync(path)) continue;
      const reply = readFileSync(path,'utf8');
      if (!reply.endsWith('\n')) continue;
      const verb = reply.slice(0,-1);
      if (readFileSync(pendingFile(dir,row.id),'utf8') !== snapshot || !verbs[row.stage].includes(verb)) { close(row,'error','system'); continue; }
      if (verb === 'escalate') {
        Object.assign(row,{stage:'user',by:'user',updated:stamp()});
        record(row,'escalate');
        row.notice=job.historyVersion;
        publish();
        remove(path);
      } else {
        const allow = verb.endsWith('allow');
        close(row,allow?'allowed':'rejected',row.stage,true,allow?'allow':'deny');
      }
    }
  }
  function end(outcome='cancelled') {
    for (const {row} of live.values()) close(row,outcome,'system',false);
  }
  return {message,poll,end, incomplete:()=>failed || live.size>0};
}
