import {attachDetails} from './approval-detail.mjs';
import {createServer} from 'node:http';
import {createHash} from 'node:crypto';
import {readFileSync, readdirSync, existsSync, writeFileSync, realpathSync, lstatSync} from 'node:fs';
import {join, relative, isAbsolute} from 'node:path';
import {fileURLToPath} from 'node:url';
import {execFile,spawnSync, spawn} from 'node:child_process';
import {promisify} from 'node:util';
import {setTimeout as delay} from 'node:timers/promises';
import {summarize} from './metrics.mjs';
import {protectedPath as sensitive} from './baseline.mjs';
import {current} from './lifecycle.mjs';
import {treeDirectory} from './worktrees.mjs';
import {validWarning} from './budget.mjs';
import {modelOptions} from './settings.mjs';
import {clean, home} from './dsh.mjs';
import {parentView} from './parent.mjs';
import {publicActivity} from './activity.mjs';
import {sanitizeEntry} from './dialogue.mjs';
import {leadSnapshot, approvalHistory, sanitizeApprovals, waitingStages} from '../web/approvals.mjs';

const exec = promisify(execFile);
const port = Number(process.env.DISPATCHER_PORT || 47831);
const root = join(home,'tasks');
const assets = new Map(['panel.js','overview.mjs','style.css','filter.mjs','approvals.mjs','report.mjs','trees.mjs','font.css','inbox.woff2','splitter.mjs']
  .map(name=>['/'+name,name]));
const types={js:'text/javascript',mjs:'text/javascript',html:'text/html',css:'text/css',woff2:'font/woff2'};
const valid = id => /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(id);
const field = s => clean(String(s || '')).replace(/[\u0000-\u001f]/g,' ').slice(0,180);
const read = file => JSON.parse(readFileSync(file,'utf8'));
function workspaceId(repo) {
  if (typeof repo !== 'string' || !repo.trim()) return 'unknown';
  let normalized=repo.trim().replace(/\\/g,'/').replace(/\/+/g,'/');
  if (normalized.length>1) normalized=normalized.replace(/\/$/,'');
  if (process.platform==='win32') normalized=normalized.toLowerCase();
  return createHash('sha256').update(normalized).digest('hex').slice(0,16);
}
function projectName(repo) {
  if (typeof repo !== 'string') return '未知工作区';
  const parts=repo.trim().replace(/\\/g,'/').split('/').filter(p=>p && p!=='.');
  const name=parts[parts.length-1] || '';
  if (!name || name==='..' || /^[A-Za-z]:$/.test(name)) return '未知工作区';
  return field(name) || '未知工作区';
}
function state(id, round) {
  if (!valid(id)) throw Error('invalid task');
  const dir = join(root,id);
  const job = read(join(dir,round ? 'round-'+round+'.json' : 'state.json'));
  if (job.id !== id) throw Error('id mismatch');
  const path=join(dir,'project.json');
  if(existsSync(path)) {
    try {
      const {root}=read(path);
      if(typeof root==='string' && isAbsolute(root)) job.projectRoot=root;
    } catch { /* A bad display override must not hide a task. */ }
  }
  if (job.status === 'running') {
    current(job);
    job.cancelling=existsSync(join(dir,'cancel'));
  }
  return job;
}
// The installed Flash preset uses the DSH default window. Headless usage
// does not report a provider override, so the UI labels the ratio as estimated.
const FLASH_WINDOW=1_048_576;
function usageView(job) {
  let usage=job.usage;
  let window=(job.model?job.model==='deepseek-flash':job.preset==='flash-max')?FLASH_WINDOW:null;
  // Older rounds may have a separately verified numeric record.
  if (!usage && job.status==='reported' && Number.isSafeInteger(job.attempt)) {
    try {
      const record=read(join(root,job.id,'usage-'+job.attempt+'.json'));
      if(record.started===job.started){
        usage=record.usage;
        if(Number.isSafeInteger(record.window)&&record.window>0)window=record.window;
      }
    } catch { /* Optional historical sample. */ }
  }
  if (!usage) return null;
  const safe={};
  for(const key of ['input','output','cacheRead','cacheInput','timedOutput','elapsedMs','context']){
    const n=usage[key];
    safe[key]=Number.isFinite(n)&&n>=0?n:null;
  }
  safe.window=window;
  return safe;
}
function view(j, detail=false) {
  const {id,role,status,tools,tokens,started,finished,review,reviewedAt,attempt,cancelling}=j;
  const row={id,role,status,tools,tokens,started,finished,review,reviewedAt,attempt,cancelling,
    workspaceId:workspaceId(j.projectRoot||j.repo),project:projectName(j.projectRoot||j.repo),
    title:field(j.title||id),writable:!!j.base,workMode:j.base?(j.workMode==='direct'?'direct':'worktree'):'direct'};
  Object.assign(row,parentView(join(root,id)));
  if(j.archived===true)row.archived=true;
  if (detail) {
    if(['initial','continue','retry','rework'].includes(j.roundKind))row.roundKind=j.roundKind;
    if(Array.isArray(j.warnings))row.warnings=j.warnings.filter(validWarning);
    if(Array.isArray(j.audit?.flags))row.flags=j.audit.flags.filter(x=>/^[a-z_]{1,32}$/.test(x));
    const lead=leadSnapshot(j.lead);
    if(lead)row.lead=lead;
    if (['read-only','workspace-write'].includes(j.permission)) row.permission=j.permission;
    if(j.model&&j.reasoningEffort){
      try{Object.assign(row,modelOptions(j));}catch{/* Ignore invalid historical metadata. */}
    }else if(j.preset==='flash-max')row.preset=j.preset;
    row.usage=usageView(j);
    row.activityVersion=j.activityVersion || 0;
    if (j.activityError) row.activityError=true;
    row.events=(j.events||[]).slice(-160).map(({at,tool,detail,status,finished,output})=>
      ({at,tool:field(tool),detail:field(detail),status,finished,output:field(output)}));
    row.files=(j.files||[]).map(f=>sensitive.test(f)?'受保护文件':field(f));
    if(status==='failed'&&typeof j.errorCode==='string'&&/^[A-Z][A-Z_]{0,63}$/.test(j.errorCode))row.errorCode=j.errorCode;
    if(j.requestedWorkMode==='auto')row.requestedWorkMode='auto';
    if(typeof j.treeCommit==='string'&&/^[a-f0-9]{40,64}$/.test(j.treeCommit))row.treeCommit=j.treeCommit;
    if(['removed','changes','recovery','busy','identity_changed','special_index','check_failed'].includes(j.treeState))row.treeState=j.treeState;
    row.exitCode=j.exitCode;
    row.reason=field(j.reason);
    if (Number.isSafeInteger(j.reviewTokens) && j.reviewTokens>=0) row.reviewTokens=j.reviewTokens;
    if (j.approvalVersion===2||j.approvalVersion===3&&j.approval==='tiered') row.approvalVersion=j.approvalVersion;
    if (['sandbox','tiered','graded','supervised','strict'].includes(j.approval)) row.approval=j.approval;
    if (Number.isSafeInteger(j.historyVersion) && j.historyVersion>0) row.historyVersion=j.historyVersion;
    if (Array.isArray(j.approvals)) row.approvals=sanitizeApprovals(j.approvals);
  } else if (status==='running' && !cancelling && Array.isArray(j.approvals)) {
    const waiting=waitingStages(sanitizeApprovals(j.approvals));
    if (waiting.length) row.approvalWaiting=waiting;
  }
  return row;
}
function dialogue(job,id,round) {
  const attempt=Number.isInteger(job.attempt)?job.attempt:(round?Number(round):1);
  let request=null,requestTruncated=false;
  try {
    const stored=read(join(root,id,'request-'+attempt+'.json'));
    if (stored && typeof stored.text==='string') {
      const entry=sanitizeEntry(stored.text);
      request=entry.text;
      requestTruncated=Boolean(stored.truncated)||entry.truncated;
    }
  } catch { /* Older tasks have no request copy. */ }
  let reply=null,replyTruncated=false;
  if (typeof job.answer==='string') {
    const entry=sanitizeEntry(job.answer);
    reply=entry.text;
    replyTruncated=Boolean(job.truncated)||entry.truncated;
  }
  const result={attempt,request,reply,requestTruncated,replyTruncated};
  if(Array.isArray(job.reviewHistory))result.reviews=job.reviewHistory.filter(x=>x?.attempt===attempt&&
    ['accept','revise'].includes(x.verdict)&&Number.isFinite(Date.parse(x.at))).map(x=>({
      verdict:x.verdict,at:x.at,reason:sanitizeEntry(x.reason).text.slice(0,2000),evidence:sanitizeEntry(x.evidence).text.slice(0,2000)
    }));
  // Read the committed prefix only: a running worker may already be appending
  // the next record. Never send the internal UUID or arbitrary JSON fields.
  if (Number.isSafeInteger(attempt) && attempt>0 && Number.isSafeInteger(job.historyVersion) && job.historyVersion>0) {
    try {
      const journal=readFileSync(join(root,id,'approval-history-'+attempt+'.jsonl'),'utf8');
      const lines=journal.split('\n').slice(0,job.historyVersion);
      const events=lines.map(line=>JSON.parse(line));
      const history=approvalHistory(events);
      if (history.reduce((n,r)=>n+r.steps.length,0)!==job.historyVersion) throw Error('Incomplete history');
      attachDetails(history,events);
      result.approvalHistory=history;
    } catch { result.historyUnavailable=true; }
  }
  if (job.activityVersion) {
    try {
      result.activity=publicActivity(read(join(root,id,'activity-'+attempt+'.json')));
    } catch { /* A missing transcript must not hide the rest of the dialogue. */ }
  }
  return result;
}
// Only cache public list summaries. Watch state replacements and local group metadata.
const rowsCache=new Map();
function stamp(path){
  const st=lstatSync(path,{bigint:true,throwIfNoEntry:false});
  return st?[st.ino,st.size,st.mtimeNs,st.ctimeNs].join('/'):'';
}
function list(){
  if (!existsSync(root)) return [];
  const rows=[],seen=new Set(),titles=stamp(join(home,'threads'));
  for(const item of readdirSync(root,{withFileTypes:true})) {
    const id=item.name;
    if(!item.isDirectory() || !valid(id)) continue;
    seen.add(id);
    try {
      const dir=join(root,id);
      const key=[titles,stamp(dir),stamp(join(dir,'state.json'))].join('|');
      const cache=rowsCache.get(id);
      if(cache?.key===key){rows.push(cache.row);continue;}
      const row=view(state(id));
      if(typeof row.started!=='string')continue;
      if(!['running','interrupted'].includes(row.status))rowsCache.set(id,{key,row});
      else rowsCache.delete(id);
      rows.push(row);
    } catch { /* A newly created run may not have published yet. */ }
  }
  for(const id of rowsCache.keys())if(!seen.has(id))rowsCache.delete(id);
  return rows.sort((a,b)=>b.started.localeCompare(a.started));
}
function overview(id){
  const selected=view(state(id));
  const group=selected.parentId?list().filter(j=>j.parentId===selected.parentId):[selected];
  const rounds=[];
  let missing=0;
  for(const row of group){
    const latest=state(row.id);
    rounds.push(latest);
    if(!Number.isSafeInteger(latest.attempt)||latest.attempt<=1)continue;
    const older=readdirSync(join(root,row.id)).map(n=>/^round-([1-9]\d*)\.json$/.exec(n))
      .filter(m=>m&&Number(m[1])<latest.attempt);
    missing+=latest.attempt-1-older.length;
    for(const match of older){
      try{
        const round=state(row.id,match[1]);
        if(round.attempt!==Number(match[1]))throw Error('Round mismatch');
        rounds.push(round);
      }catch{missing++;}
    }
  }
  return {...summarize(rounds),missing};
}
function mask(text){
  if (/-----BEGIN [^-]*PRIVATE KEY-----/.test(text)) return '已隐藏密钥材料';
  return text.split('\n').map(line=> {
    if (/authorization|cookie|(?:password|passwd|secret|token|api[_-]?key)\s*["']?\s*[:=]|:\/\/[^/\s]+@|[A-Za-z0-9+_/-]{40,}/i.test(line))
      return line.slice(0,1)+' [已隐藏敏感行]';
    return clean(line).replace(/(?:\b[A-Z]:[\\/]Users[\\/]|\/(?:Users|home)\/)[^\\/\s]+/ig,'~').slice(0,500);
  }).join('\n');
}
async function changes(job) {
  if(job.workMode==='direct'){
    if(!job.base||job.status==='running'||!Number.isSafeInteger(job.attempt))return [];
    return read(join(root,job.id,'preview-'+job.attempt+'.json'));
  }
  const cwd=join(root,job.id,'tree');
  if(!job.base)return [];
  if(relative(cwd,job.cwd))throw Error('worktree unavailable');
  return preview(job,cwd);
}

// Only the dispatcher can generate a direct preview. HTTP never reads a
// mutable project directory based on stored task metadata.
export function directPreview(job,before,baseline){
  return preview(job,job.repo,before,baseline);
}
async function preview(job,cwd,before,baseline=[]) {
  if (!job.base || !/^[0-9a-f]{40,64}$/.test(job.base)) return [];
  if (relative(realpathSync(cwd),cwd)) throw Error('worktree unavailable');
  const env={...process.env};
  for(const k of Object.keys(env)) if(/^GIT_/i.test(k))delete env[k];
  env.GIT_OPTIONAL_LOCKS='0';
  const git=async(...args)=>(await exec('git',['--literal-pathspecs','-c','core.fsmonitor=false',...args],
    {cwd,env,timeout:4500,windowsHide:true,maxBuffer:1024*1024})).stdout;
  const diff=['diff','--no-ext-diff','--no-textconv','--no-color','--no-renames'];
  const [tracked,extra]=await Promise.all([git(...diff,'--name-only','-z',job.base,'--'),
    git('ls-files','-z','--others','--exclude-standard','--')]);
  const entries=[];
  let budget=50000;
  const files=before?job.files:[...new Set((tracked+extra).split('\0').filter(Boolean))];
  const prior=new Map(baseline.map(({file,text})=>[file,text]));
  const added=new Set(extra.split('\0'));
  const eligible=files.slice(0,30).filter(f=>!before?.has(f)&&!added.has(f)&&!sensitive.test(f)&&
    job.scope.some(s=>f===s||f.startsWith(s+'/'))&&!/[\r\n"\\]/.test(f));
  const patches=new Map();
  if(eligible.length){
    try{
      const raw=await git('-c','core.quotePath=false',...diff,'--src-prefix=a/','--dst-prefix=b/','-U2',job.base,'--',...eligible);
      const headers=new Map(eligible.map(f=>['diff --git a/'+f+' b/'+f,f]));
      for(const part of raw.split(/(?=^diff --git )/m)){
        const name=headers.get(part.slice(0,part.indexOf('\n')));
        if(name)patches.set(name,part);
      }
    }catch{ /* Fall back to per-file limits on oversized output. */ }
  }
  for(const f of files.slice(0,30)){
    if (!budget) break;
    if (sensitive.test(f) || !job.scope.some(path=>f===path||f.startsWith(path+'/'))) {
      entries.push({file:'受保护或超出范围的文件',text:'不提供预览'}); continue;
    }
    if(before?.has(f)&&!prior.has(f)){
      entries.push({file:field(f),text:'本轮开始前已有改动，请在本机核对'}); continue;
    }
    const file=join(cwd,f);
    let text='';
    try {
      if (existsSync(file)) {
        const path=relative(cwd,realpathSync(file));
        const stat=lstatSync(file);
        if (!stat.isFile() || stat.nlink!==1 || path.startsWith('..') || isAbsolute(path) || stat.size>512000)
          throw Error('unsafe or large');
      }
      if(prior.has(f)){
        if(!existsSync(file))text=prior.get(f).split(/\r?\n/).map(line=>'-'+line).join('\n');
        else {
          const r=spawnSync('git',[...diff,'--no-index','-U2','--','-',f],{
            cwd,env,windowsHide:true,timeout:4500,input:prior.get(f),encoding:'utf8'});
          if(![0,1].includes(r.status))throw Error('diff unavailable');
          text=r.stdout.slice(Math.max(0,r.stdout.indexOf('@@ ')));
        }
      }else if (added.has(f)) {
        const data=readFileSync(file,'utf8');
        if(data.includes('\0')) throw Error('binary');
        text=data.trimEnd().split(/\r?\n/).map(line=>'+'+line).join('\n');
      } else {
        const patch=patches.get(f)??await git(...diff,'-U2',job.base,'--',f);
        text=patch.slice(patch.indexOf('@@ ')>=0?patch.indexOf('@@ '):0);
      }
      text=mask(text);
    } catch { text='文件过大、类型不支持或已变化'; }
    const size=Math.min(15000,budget);
    entries.push({file:field(f),text:text.slice(0,size),truncated:text.length>size});
    budget-=Math.min(size,text.length);
  }
  return entries;
}
// Keep filesystem scans and Git calls off the monitor's request loop.
async function treeCommand(...args){
  const cli=fileURLToPath(new URL('./dispatch.mjs',import.meta.url));
  const {stdout}=await exec(process.execPath,[cli,...args],{windowsHide:true,maxBuffer:8*1024*1024});
  return JSON.parse(stdout);
}

function openExplorer(directory){
  return new Promise((resolve,reject)=>{
    const exe=join(process.env.SystemRoot,'explorer.exe');
    const child=spawn(exe,[directory],{shell:false,stdio:'ignore'});
    child.once('error',reject);
    child.once('spawn',()=>{child.unref();resolve();});
  });
}

export function createDashboard({openDirectory=process.platform==='win32'?openExplorer:null}={}) {
  let scan;
  const server=createServer(async (req,res)=>{
    const host='127.0.0.1:'+req.socket.localPort;
    const send=(code,body,type='application/json')=>{
        res.writeHead(code,{'Content-Type':type.startsWith('font/')?type:type+'; charset=utf-8','Cache-Control':'no-store',
        'Content-Security-Policy':"default-src 'self'; frame-ancestors 'none'; object-src 'none'; base-uri 'none'; form-action 'none'",
        'X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer','Cross-Origin-Resource-Policy':'same-origin'});
      res.end(type==='application/json'?JSON.stringify(body):body);
    };
    const landing=req.method==='GET' && /^\/(?:\?view=[a-z]{1,16})?$/.test(req.url);
    if(req.headers.host!==host || (!landing && req.headers.origin && req.headers.origin!=='http://'+host) ||
       (!landing && req.headers['sec-fetch-site'] && !['same-origin','none'].includes(req.headers['sec-fetch-site'])))
      return send(403,{});
    try {
      if(landing || (req.method==='GET' && assets.has(req.url))){
        const name=landing?'index.html':assets.get(req.url);
        return send(200,readFileSync(new URL('../web/'+name,import.meta.url)),
          types[name.split('.').at(-1)]);
      }
      if(req.headers['x-dispatcher']!=='local')return send(403,{});
      if(req.url==='/api/health' && req.method==='GET')return send(200,{service:'dsh-dispatcher',pid:process.pid});
      if(req.url==='/api/stop' && req.method==='POST'){
        send(200,{stopped:true});server.close();return;
      }
      if(req.url==='/api/worktrees'&&req.method==='GET'){
        scan??=treeCommand('worktrees').finally(()=>{scan=null;});
        const rows=await scan;
        return send(200,openDirectory?rows:rows.map(r=>({...r,canOpen:false})));
      }
      const openRoute=/^\/api\/worktrees\/([A-Za-z0-9_-]+)\/open$/.exec(req.url);
      if(openRoute){
        if(req.method!=='POST')return send(405,{});
        if(req.headers.origin!=='http://'+host)return send(403,{});
        if(req.headers['transfer-encoding']||Number(req.headers['content-length']||0)!==0)return send(400,{});
        if(!openDirectory)return send(501,{});
        const directory=treeDirectory(root,openRoute[1]);
        if(!directory)return send(404,{});
        try{await openDirectory(directory);}catch{return send(503,{});}
        return send(200,{opened:true});
      }
      const reclaimRoute=/^\/api\/worktrees\/([A-Za-z0-9_-]+)\/reclaim$/.exec(req.url);
      if(reclaimRoute){
        if(req.method!=='POST')return send(405,{});
        const key=req.headers['x-tree-preview'];
        if(req.headers.origin!=='http://'+host||!valid(reclaimRoute[1])||typeof key!=='string'||!/^[a-f0-9]{64}$/.test(key))
          return send(403,{});
        const result=await treeCommand('reclaim',reclaimRoute[1],'--preview',key);
        return send(result.state==='removed'?200:409,result);
      }
      if(req.url==='/api/tasks' && req.method==='GET') return send(200,list());
      const dialogueRoute=/^\/api\/tasks\/([A-Za-z0-9_-]+)\/dialogue(?:\/([1-9]\d{0,5}))?$/.exec(req.url);
      if(dialogueRoute){
        if(req.method!=='GET')return send(405,{});
        const [,id,round]=dialogueRoute;
        return send(200,dialogue(state(id,round),id,round));
      }
      const route=/^\/api\/tasks\/([A-Za-z0-9_-]+)(?:\/(diff|summary|cancel|[1-9]\d{0,5}))?$/.exec(req.url);
      if(!route)return send(404,{});
      const [,id,op]=route;
      if(op==='cancel' && req.method==='POST'){
        const j=state(id);
        if (j.status!=='running' || !existsSync(join(root,id,'running.lock')) ||
          req.headers['x-started']!==j.started)return send(409,{});
        writeFileSync(join(root,id,'cancel'),'cancel');
        return send(202,{requested:true});
      }
      if(req.method!=='GET'||op==='cancel')return send(405,{});
      if(op==='summary')return send(200,overview(id));
      if(op==='diff')return send(200,await changes(state(id)));
      return send(200,view(state(id,op),true));
    } catch { return send(404,{error:'unavailable'}); }
  });
  return server;
}
export async function dashboard(action) {
  if (!Number.isInteger(port)||port<1024||port>65535)throw Error('Invalid dashboard port');
  const url='http://127.0.0.1:'+port;
  const api=async (op,method='GET')=>(await fetch(url+'/api/'+op,{method,headers:{'X-Dispatcher':'local'},
    redirect:'error',signal:AbortSignal.timeout(1200)})).json();
  async function health(){
    try {const info=await api('health');return info.service==='dsh-dispatcher'?info:null;} catch{return null;}
  }
  let info=await health();
  if(action==='stop')return info?api('stop','POST'):{stopped:true};
  if(!info){
    const child=spawn(process.execPath,[fileURLToPath(import.meta.url),'serve'],{
      detached:true,stdio:'ignore',cwd:dirnameOfScript(),windowsHide:true,
      env:Object.fromEntries(Object.entries(process.env).filter(([k])=>/^(PATH|PATHEXT|SYSTEMROOT|USERPROFILE|HOME|WINDIR|TEMP|TMP|LOCALAPPDATA|DISPATCHER_HOME|DISPATCHER_PORT)$/i.test(k)))
    });
    child.unref();
    for(let i=0;i<25 && !info;i++){await delay(120);info=await health();}
  }
  if(!info)throw Error('Dashboard unavailable. Check DISPATCHER_PORT or run node scripts/dashboard.mjs serve');
  return {url,...info};
}
function dirnameOfScript(){return fileURLToPath(new URL('.',import.meta.url));}
if (process.argv[2]==='serve' && process.argv[1]===fileURLToPath(import.meta.url))
  createDashboard().listen(port,'127.0.0.1');
