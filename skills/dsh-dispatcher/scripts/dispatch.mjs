#!/usr/bin/env node
import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync,
  writeFileSync, unlinkSync } from 'node:fs';
import { join, relative } from 'node:path';
import { randomUUID } from 'node:crypto';
import {configure,modelOptions} from './settings.mjs';
import {inventory,applyPreview} from './worktrees.mjs';
import {cleanup,reclaim} from './cleanup.mjs';
import {git,inspect} from './changes.mjs';
import {json,summary,current,readStatus,listJobs,brief,locked,recordReview,resumeKind} from './lifecycle.mjs';
import {conflicts,prepare,backups,signature} from './baseline.mjs';
import {audit} from './report.mjs';
import {plan,message,preflight} from './planning.mjs';
import { runtime, execute, doctor, clean, home } from './dsh.mjs';
import { collectActivity } from './activity.mjs';
import { sanitizeEntry } from './dialogue.mjs';
import { leadSnapshot } from '../web/approvals.mjs';
import { attachParent, hostThread, linkThread, validateParent } from './parent.mjs';
import {acquireWriter, snapshot as workspaceSnapshot, verifyDirect} from './direct.mjs';
import { observe, validId } from './observe.mjs';
import { launch, assignment } from './background.mjs';
import { approvalsCommand } from './approvals.mjs';

const [op, id, ...extra] = process.argv.slice(2);
const worker = typeof process.send==='function' && ['run','resume'].includes(op) &&
  extra.length===1 && extra[0]==='--worker';
let acknowledged=false;
const root = join(home, 'tasks');
const help = 'configure [--apply] < settings.json | plan | status [ID|--current] [--brief] | pending --current | events/wait --current | archive/restore ID | cleanup ID [--worktree] [--apply] | reclaim ID [--apply] | worktrees [--auto] | doctor | dashboard [stop] | start ID < task.json | run ID [--background] < task.json | resume ID [--background] < feedback.txt | events (ID or --any IDs) [--cursor TOKEN] | wait (ID or --any IDs) [--cursor TOKEN] [--timeout SECONDS] | bind [IDs...] | group ID < parent.json | status [ID] | result ID | cancel ID | pending ID | decide ID UUID allow|deny|escalate|user-allow|user-deny | review ID accept|revise --attempt N [--failed] [--evidence] [--correct]';
const output = value => console.log(JSON.stringify(value, null, 2));
function save(file, value) {
  const tmp = file + '.' + randomUUID();
  writeFileSync(tmp, JSON.stringify(value, null, 2), { mode: 0o600 });
  // Windows readers and virus scanners can briefly deny replacement of an open file.
  for (let i=0; ;i++) {
    try { renameSync(tmp, file); return; }
    catch (err) {
      if (process.platform !== 'win32' || i>=6 || !['EPERM','EBUSY','EACCES'].includes(err.code)) {
        try { unlinkSync(tmp); } catch { /* Preserve the original error. */ }
        throw err;
      }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,10 * 2**i);
    }
  }
}
function input() {
  if (process.stdin.isTTY) throw Error('Supply task or feedback on stdin');
  const s = readFileSync(0,'utf8').replace(/^\uFEFF/,'').trim();
  if (!s || s.length > 64000) throw Error('Expected 1–64000 characters on stdin');
  return s;
}
function query(){
  const args=process.argv.slice(3);
  const compact=args.includes('--brief'),group=args.includes('--current');
  if(op==='status'){
    const ids=args.filter(a=>!['--brief','--current'].includes(a));
    if(ids.length>1||!ids.every(validId)||group&&ids.length||new Set(args).size!==args.length)throw Error(help);
    const project=compact?brief:x=>x;
    return ids.length?project(readStatus(join(root,ids[0],'state.json'))):listJobs(root,group).map(project);
  }
  if(!group)return observe(op,args,root,readStatus);
  const jobs=listJobs(root,true);
  if(op==='pending'){
    if(args.length!==1)throw Error(help);
    return jobs.flatMap(j=>approvalsCommand(join(root,j.id),j,[]).map(row=>({...row,task:j.id,attempt:j.attempt})));
  }
  const options=args.filter(x=>x!=='--current');
  if(args.length!==options.length+1||options.length%2||options.some((a,i)=>i%2===0&&!['--timeout','--cursor'].includes(a)))
    throw Error(help);
  if(!jobs.length)return observe(op,options,root,readStatus,true);
  return observe(op,['--any',...jobs.map(j=>j.id),...options],root,readStatus);
}

async function main() {
  if (!op || op === '--help') return console.log(help);
  if(op==='worktrees'&&!extra.length&&(!id||id==='--auto')){
    const rows=inventory(root,!!id);
    if(!id)return output(rows);
    return output(rows.map(row=>{
      try{return applyPreview(root,row.id,row.key,save);}
      catch{return {id:row.id,state:'check_failed'};}
    }));
  }
  if(op==='reclaim'&&extra.length===2&&extra[0]==='--preview')
    return output(applyPreview(root,id,extra[1],save));
  if(op==='configure'&&(!id||id==='--apply')&&!extra.length)
    return output(configure(realpathSync(process.cwd()),JSON.parse(input()),id==='--apply'));
  if (op === 'doctor' && !id) return output(doctor(runtime()));
  if (op === 'dashboard' && (!id || id === 'stop') && !extra.length) {
    const { dashboard } = await import('./dashboard.mjs');
    return output(await dashboard(id));
  }
  if(['status','events','wait'].includes(op)||op==='pending'&&id==='--current')return output(await query());
  if(op==='plan'&&!id){
    const rt=runtime(),j=plan(JSON.parse(input()),rt);
    const info=doctor(rt),{approval}=j;
    const before=j.base&&j.workMode==='direct'?workspaceSnapshot({...j,cwd:j.repo},git):null;
    const overlap=before?conflicts(j,before):[];
    const baseline=overlap.length?signature(j,before):undefined;
    const {pendingDependencies,writerBusy}=preflight(j);
    const compatible=approval==='strict'||info.reviewCompatible;
    return output({runtime:info.source,version:info.version,compatible,model:j.model,reasoningEffort:j.reasoningEffort,permission:j.permission,approval,workMode:j.workMode,requestedWorkMode:j.requestedWorkMode,workModeReason:j.workModeReason,
      base:j.base,branch:before?.branch,overlap,baseline,pendingDependencies,writerBusy,
      ready:compatible&&!pendingDependencies.length&&!writerBusy&&(!overlap.length&&!j.baseline||!!baseline&&j.baseline===baseline)});
  }
  if(op==='bind'){
    const thread=hostThread();
    if(!thread)throw Error('Missing host thread ID');
    const ids=process.argv.slice(3);
    if(!ids.every(validId)||new Set(ids).size!==ids.length)throw Error('Expected unique task IDs');
    const dirs=ids.map(taskId=>{
      const dir=join(root,taskId);
      if(readStatus(join(dir,'state.json')).id!==taskId)throw Error('Task ID mismatch');
      return dir;
    });
    linkThread(root,dirs,thread,save);
    return output({bound:ids.length,titleAvailable:!!thread.title});
  }
  const background=['run','resume'].includes(op) && extra.length===1 && extra[0]==='--background';
  if (!validId(id) || (!['review','decide','cleanup','reclaim'].includes(op) && !background && !worker && extra.length))
    throw Error(help);
  const dir = join(root,id);
  const file = join(dir,'state.json');
  const lock = join(dir,'running.lock');
  const cancel = join(dir,'cancel');
  if (op === 'group') {
    if (readStatus(file).id !== id) throw Error('Task ID mismatch');
    if(existsSync(join(dir,'thread.json')))throw Error('Task already has a host thread');
    attachParent(dir,validateParent(JSON.parse(input())));
    return output({id,grouped:true});
  }
  if (op === 'pending' || op === 'decide') {
    if (op === 'decide' && extra.length !== 2) throw Error(help);
    return output(approvalsCommand(dir,readStatus(file),extra));
  }
  if (op === 'result')return output(current(json(file)));
  if(['review','archive','restore','cleanup','reclaim'].includes(op))return locked(dir,()=>{
    const job=current(json(file));
    if(job.id!==id)throw Error('Task ID mismatch');
    if(op==='cleanup'){
      const result=cleanup(dir,job,extra);
      if(result.apply&&result.worktree)persist();
      return output(result);
    }
    function persist(){
      save(join(dir,'round-'+job.attempt+'.json'),job);
      save(file,job);
    }
    if(op==='reclaim'){
      if(extra.length>1||extra.length&&extra[0]!=='--apply')throw Error('reclaim ID [--apply]');
      const apply=extra.length===1;
      const treeState=reclaim(dir,job,apply);
      if(apply&&['removed','changes','check_failed','busy','recovery'].includes(treeState)&&treeState!==job.treeState){
        job.treeState=treeState;
        persist();
      }
      return output({id,apply,treeState,treeCommit:job.treeCommit});
    }
    if(op==='review'){
      if(recordReview(job,extra,input))persist();
      if(job.workMode==='worktree'&&job.requestedWorkMode==='auto'&&job.status==='reported'&&job.review==='accept'){
        const state=reclaim(dir,job,true);
        if(job.treeState!==state){
          job.treeState=state;
          persist();
        }
      }
      return output(brief(job));
    }
    if(['running','interrupted'].includes(job.status))throw Error('Cannot archive an active or interrupted job');
    job.archived=op==='archive';
    save(file,job);
    return output({id,archived:job.archived});
  });
  if (op === 'cancel') {
    if (!existsSync(lock) || readStatus(file).status !== 'running') throw Error('No live dispatcher');
    writeFileSync(cancel,'cancel');
    return output({id, requested:'cancel'});
  }
  if (op==='start' || background) return output(await launch(op==='start'?'run':op,id,input()));
  if (!['run','resume'].includes(op)) throw Error(help);
  const text = worker ? await assignment() : input();
  const rt = runtime();
  let j, task, release, before, baselineFiles, previous;
  try {
    const spec=op==='run'?JSON.parse(text):undefined;
    let lead=spec?.lead;
    if(lead===undefined && process.env.DISPATCHER_LEAD){
      try{ lead=JSON.parse(process.env.DISPATCHER_LEAD); }
      catch{ throw Error('Invalid lead permission metadata'); }
    }
    const snapshot=leadSnapshot(lead);
    if(lead!==undefined && !snapshot)throw Error('Invalid lead permission metadata');
    if (op === 'run') {
      task = spec.task;
      j={id,...plan(spec,rt,id),attempt:1,roundKind:'initial'};
      if(preflight(j).pendingDependencies.length)throw Object.assign(Error('Dependencies must be accepted first.'),{errorCode:'DEPENDENCY_PENDING'});
      // Project metadata is local to the monitor. Never use it for execution or permissions.
      const {parent,projectRoot}=spec;
      mkdirSync(root,{recursive:true,mode:0o700});
      j.cwd=j.workMode==='worktree'?join(dir,'tree'):j.repo;
      if(j.base&&j.workMode==='direct'){
        release=acquireWriter(home,j);
        before=workspaceSnapshot(j,git);
        prepare(j,before);
        if(j.saveBaseline){
          baselineFiles=backups(j,before);
          prepare(j,workspaceSnapshot(j,git));
        }
      }
      mkdirSync(dir,{mode:0o700});
      const thread=hostThread();
      if(thread)linkThread(root,[dir],thread,save);
      else if(parent)attachParent(dir,parent);
      if(projectRoot) save(join(dir,'project.json'),{root:realpathSync(projectRoot)});
    }
    writeFileSync(lock, String(process.pid), {flag:'wx',mode:0o600});
    try {
      if (op === 'resume') {
        const prev = previous = json(file);
        if (!prev.session || prev.status === 'running' || prev.id !== id) throw Error('No resumable session');
        if(prev.workMode==='worktree'&&(prev.treeState==='removed'||!existsSync(prev.cwd)))
          throw Error('Worktree no longer available. Start a new task.');
        if(prev.workMode!=='direct')inspect(prev);
        if (relative(prev.cwd,realpathSync(prev.cwd)) !== '') throw Error('Workspace moved');
        j = { ...summary(prev), attempt:prev.attempt+1 };
        if(prev.outside?.length)throw Object.assign(Error('Out-of-scope changes. Check files and use a new task.'),{errorCode:'WORKSPACE_CONFLICT',nextAction:'review_workspace'});
        delete j.audit; delete j.errorCode; delete j.nextAction;delete j.baseline;delete j.saveBaseline;
        delete j.treeState; delete j.review; delete j.reviewedAt; delete j.files; delete j.outside;
        delete j.error; delete j.exitCode; delete j.reason; delete j.truncated;
        task = text;
      }
      if(op==='resume'&&j.base&&j.workMode==='direct'){
        release=acquireWriter(home,j);
        before=workspaceSnapshot(j,git);
        if(!existsSync(join(dir,'checkpoint-'+(j.attempt-1)+'.json')))throw Object.assign(
          Error('Missing verified checkpoint. Review files and use a new task.'),{errorCode:'MISSING_CHECKPOINT',nextAction:'review_workspace'});
        const last=json(join(dir,'checkpoint-'+(j.attempt-1)+'.json'));
        if(last.branch!==before.branch||last.index!==before.index||last.scoped!==before.scoped)
          throw Object.assign(Error('Workspace changed since last round. Review before starting a new job.'),{errorCode:'WORKSPACE_CONFLICT',nextAction:'review_workspace'});
      }
      if(op==='resume'){
        if(j.dependsOn?.length&&preflight(j).pendingDependencies.length)throw Object.assign(Error('Dependencies must be accepted first.'),{errorCode:'DEPENDENCY_PENDING'});
        j.roundKind=resumeKind(previous);
        if(process.env.DISPATCHER_RETENTION==='metadata'){
          if(j.requiredChecks?.length)throw Error('Start a new metadata task without requiredChecks.');
          j.retention='metadata';
        }
      }
      j.lead=snapshot??undefined;
      j.approvalWaitMs=0;
      j.warnings=[];
      if (existsSync(cancel)) unlinkSync(cancel);
      const saveProgress = () => save(file,j);
      Object.assign(j, {status:'running',pid:process.pid, tools:0, events:[], tokens:null, usage:null, started:new Date().toISOString()});
      j.approval ??= 'strict';
      j.approvals=[];
      j.historyVersion=0;
      j.reviewTokens=null;
      Object.assign(j,modelOptions({model:j.model??'deepseek-flash',reasoningEffort:j.reasoningEffort??'max'}));
      j.activityVersion=0;
      delete j.activityError;
      const activity=j.retention==='metadata'||process.env.DISPATCHER_ACTIVITY==='off' ? null : collectActivity(data=>{
        if (j.activityError) return;
        try { save(join(dir,'activity-'+j.attempt+'.json'),data); }
        catch { j.activityError=true; }
        j.activityVersion++;
        saveProgress();
      });
      delete j.finished;
      saveProgress();
      try {
        if (op === 'run' && j.workMode==='worktree') git(j.repo,'worktree','add','--detach',j.cwd,j.base);
        if(j.retention!=='metadata')save(join(dir,'request-'+j.attempt+'.json'),sanitizeEntry(task));
        if(baselineFiles)save(join(dir,'baseline-'+j.attempt+'.json'),baselineFiles);
        if (worker) {
          if (!process.connected) throw Error('Startup channel closed');
          const {attempt,pid,status,approval,permission,started,workMode,requestedWorkMode,workModeReason}=j;
          await new Promise((resolve,reject)=>process.send({id,attempt,pid,status,approval,permission,started,workMode,requestedWorkMode,workModeReason},
            err=>err?reject(err):resolve()));
          acknowledged=true;
        }
        try {
          await execute(rt,j,message(j,task),saveProgress,()=>existsSync(cancel),activity);
        } finally {
          if(before){
            const after=workspaceSnapshot(j,git);
            verifyDirect(j,before,after);
            const {branch,index,scoped}=after;
            save(join(dir,'checkpoint-'+j.attempt+'.json'),{branch,index,scoped});
            if(activity) {
              try {
                const {directPreview}=await import('./dashboard.mjs');
                save(join(dir,'preview-'+j.attempt+'.json'),await directPreview(j,before.files,baselineFiles));
              } catch { /* Preview failure must not change the execution result. */ }
            }
          } else inspect(j);
        }
      } catch (err) {
        // Preserve why execution stopped, alongside any post-run scope violation.
        if (!['cancelled','timeout'].includes(j.status)) j.status = 'failed';
        j.errorCode=j.outside?.length?'OUT_OF_SCOPE':err.errorCode??j.errorCode??'EXECUTION_ERROR';
        if(j.outside?.length)j.nextAction='review_workspace';
        j.error = clean([err.message,j.error].filter(Boolean).join(' / ')).slice(0,600);
      }
      if(j.answer)j.audit=audit(j);
      const ephemeral=j.retention==='metadata'?j.answer:undefined;
      if(j.retention==='metadata')delete j.answer;
      j.finished = new Date().toISOString();
      save(join(dir,'round-'+j.attempt+'.json'),j);
      saveProgress();
      if (!worker) output(ephemeral?{...j,answer:ephemeral}:j);
      else if (!acknowledged && process.connected) process.send({error:j.error||'Cannot start task'});
      if (j.status !== 'reported') process.exitCode = 1;
    } finally {
      unlinkSync(lock);
    }
  } finally {
    release?.();
  }
}
main().catch(err => {
  const failure={error:clean(err.message).slice(0,600),errorCode:err.errorCode??'INVALID_REQUEST',nextAction:err.nextAction};
  if (!worker) output(failure);
  else if (!acknowledged && process.connected) process.send(failure);
  process.exitCode = 1;
});
