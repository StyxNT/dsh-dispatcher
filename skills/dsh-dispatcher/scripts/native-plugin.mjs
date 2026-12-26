// Pinned DSH Headless plugin. Keep the role sandbox active and answer only
// one-shot escalation requests issued by a matching local native tool body.
import {reviewer} from './review-plugin.mjs';
import {reviewable,validEscalation} from './approvals.mjs';
import {AsyncLocalStorage} from 'node:async_hooks';
import {randomUUID} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {join,relative} from 'node:path';

import {compatible} from './compat.mjs';
export const name='dispatcher-native';
export const inject=['permissionPresets','approval','tools','workingDirectory','llm','sessions'];
const modes=['read-only','workspace-write'];

export function installBridge(ctx,expected,ask,mode='sandbox'){
  if(!['tiered','graded','supervised','sandbox'].includes(mode))throw Error('Invalid native review mode');
  if(!modes.includes(expected))throw Error('Restricted sandbox required');
  const current=new AsyncLocalStorage();
  const confined=exec=>exec.agent && !exec.signal.aborted &&
    ctx.permissionPresets.permissionState(exec.agent.session).sandbox===expected &&
    ctx.approval.overrideOf(exec.agent.session)==='ask';
  const cleared=new WeakMap();
  const deny={kind:'deny',reason:'Dispatcher did not authorize this call. Stop and report the blocker.'};
  const everyCall=mode==='graded'||mode==='supervised';
  // Review ordinary tools before execution. Escalating tools
  // are reviewed exactly once, at their bound native request, before elevation.
  if(everyCall)ctx.on('tools/pre-execute',async(exec,next)=>{
    if(!confined(exec))return deny;
    const action=JSON.stringify(exec.arguments);
    if(exec.parent===undefined && exec.name==='run_code'){
      if(exec.arguments?.sandbox_permissions!=null)return deny;
    }else if(exec.arguments?.sandbox_permissions==null){
      if(!await ask({type:'start',id:randomUUID(),tool:exec.name,action},exec.signal,exec))return deny;
    }else if(exec.host!==undefined||!exec.callId||
      !validEscalation(expected,exec.name,exec.arguments))return deny;
    if(!confined(exec)||JSON.stringify(exec.arguments)!==action)return deny;
    cleared.set(exec,action);
    return next();
  },{prepend:true});
  ctx.tools.guard(exec=>{
    if(!confined(exec))return deny.reason;
    if(everyCall){
      const action=cleared.get(exec);
      if(!cleared.delete(exec)||action!==JSON.stringify(exec.arguments))return deny.reason;
    }
  });
  ctx.on('tools/execute',async(exec,next)=>{
    // A nested tool gets its own context, even when it asks for no permissions.
    const args=exec.arguments;
    if(!args?.sandbox_permissions)return current.run(null,next);
    const state={exec,action:JSON.stringify(args),used:false,live:true};
    try {
      return await current.run(state,next);
    } finally { state.live=false; }
  },{prepend:true});

  ctx.on('approval/request',async req=>{
    const state=current.getStore();
    if(!state?.live || state.used)return 'rejected';
    state.used=true;
    const {exec,action}=state;
    const {sandbox_permissions:target,justification}=exec.arguments;
    const valid=()=>state.live && confined(exec) && !req.signal?.aborted &&
      req.agent===exec.agent && req.toolName===exec.name && validEscalation(expected,exec.name,exec.arguments) &&
      typeof exec.callId==='string' && exec.callId.length>0 && req.callId===exec.callId &&
      exec.host===undefined && JSON.stringify(exec.arguments)===action &&
      req.reason==='escalate sandbox to '+target+': '+justification;
    if(!valid())return 'rejected';
    const cwd=await ctx.workingDirectory.ensure(exec.agent,exec.signal);
    if(typeof cwd!=='string'||relative(process.cwd(),cwd)!==''||!valid())return 'rejected';
    const ok=await ask({type:mode==='sandbox'?'native':'start',id:randomUUID(),tool:exec.name,
      target,action:action.length<=4096?action:undefined},exec.signal,exec);
    if(ok!==true || !valid())return 'rejected';
    const after=await ctx.workingDirectory.ensure(exec.agent,exec.signal);
    return typeof after==='string' && relative(cwd,after)==='' &&
      relative(process.cwd(),after)==='' && valid() ? 'allowed-once' : 'rejected';
  },{prepend:true});
}

export async function apply(ctx){
  if(!process.send || !process.connected)throw Error('Dispatcher IPC required');
  const base=join(process.resourcesPath,'app.asar','dsh','node_modules','@deepseek-ai');
  for(const pkg of ['dsh-user-approval','dsh-sandbox','dsh-tools']){
    const meta=JSON.parse(readFileSync(join(base,pkg,'package.json'),'utf8'));
    if(!compatible(meta.version))throw Error('Unsupported native approval integration');
  }
  const waiting=new Map();
  process.on('message',m=>{
    if(m?.type==='decision')waiting.get(m.id)?.(m.allow===true);
  });
  process.once('disconnect',()=>{
    for(const finish of waiting.values())finish(false);
    process.exit(1);
  });
  process.channel.unref();
  const expected=process.argv[process.argv.indexOf('--permission-mode')+1];
  const mode=process.env.DISPATCH_BRIDGE;
  const classify=mode==='sandbox'?null:await reviewer(ctx);
  const request=(message,signal)=>new Promise(resolve=>{
    const {id}=message;
    function finish(ok){
      waiting.delete(id);
      signal.removeEventListener('abort',cancel);
      resolve(ok);
    }
    function cancel(){
      finish(false);
      if(process.connected)process.send({type:'withdraw',id});
    }
    if(signal.aborted||!process.connected)return resolve(false);
    waiting.set(id,finish);
    signal.addEventListener('abort',cancel,{once:true});
    process.send(message,err=>{if(err)finish(false);});
  });
  installBridge(ctx,expected,async(message,signal,exec)=>{
    if(!classify)return request(message,signal);
    const {id,action,target}=message;
    if(signal.aborted||!process.connected)return false;
    const start={type:'start',id,tool:exec.name,...(target?{target,action}:mode==='graded'?{action}:{})};
    // Unsafe native starts are closed immediately by the broker.
    const safe=reviewable(action);
    if((target||mode==='graded')&&!safe)return request(start,signal);
    process.send(start);
    const state={};
    let risk='error';
    if(safe){
      try{risk=await classify(exec,state);}catch{ /* fail closed */ }
    }
    if(signal.aborted){
      if(process.connected)process.send({type:'withdraw',id});
      return false;
    }
    const hard=risk==='high'||risk==='error'||JSON.stringify(exec.arguments)!==action;
    const allowed=await request({type:'verdict',id,action:safe?action:undefined,
      risk,decision:state.decision,reason:state.reason,tokens:state.tokens,hard},signal);
    return allowed && !hard;
  },mode);
  process.send({type:'ready',bridge:'native',mode});
}
