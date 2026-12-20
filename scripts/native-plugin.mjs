// Pinned DSH Headless plugin. Keep the role sandbox active and answer only
// one-shot escalation requests issued by a matching local native tool body.
import {AsyncLocalStorage} from 'node:async_hooks';
import {randomUUID} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {join,relative} from 'node:path';

export const name='dispatcher-native';
export const inject=['permissionPresets','approval','tools','workingDirectory'];
const tools=new Set(['write','edit','apply_patch','pwsh','bash']);
const modes=['read-only','workspace-write'];

export function installBridge(ctx,expected,ask){
  if(!modes.includes(expected))throw Error('Restricted sandbox required');
  const current=new AsyncLocalStorage();
  const confined=exec=>exec.agent && !exec.signal.aborted &&
    ctx.permissionPresets.permissionState(exec.agent.session).sandbox===expected &&
    ctx.approval.overrideOf(exec.agent.session)==='ask';
  ctx.tools.guard(exec=>confined(exec)?undefined:'Unexpected sandbox or approval policy');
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
    const {sandbox_permissions:mode,justification}=exec.arguments;
    const valid=()=>state.live && confined(exec) && !req.signal?.aborted &&
      req.agent===exec.agent && req.toolName===exec.name && tools.has(exec.name) &&
      typeof exec.callId==='string' && exec.callId.length>0 && req.callId===exec.callId &&
      exec.host===undefined && JSON.stringify(exec.arguments)===action &&
      (mode==='danger-full-access'||(mode==='workspace-write'&&expected==='read-only')) &&
      typeof justification==='string' && justification.trim() &&
      req.reason==='escalate sandbox to '+mode+': '+justification;
    if(!valid())return 'rejected';
    const cwd=await ctx.workingDirectory.ensure(exec.agent,exec.signal);
    if(typeof cwd!=='string'||relative(process.cwd(),cwd)!==''||!valid())return 'rejected';
    const ok=await ask({type:'native',id:randomUUID(),tool:exec.name,
      action:action.length<=4096?action:undefined},exec.signal);
    return ok===true && valid() ? 'allowed-once' : 'rejected';
  },{prepend:true});
}

export function apply(ctx){
  if(!process.send || !process.connected)throw Error('Dispatcher IPC required');
  const base=join(process.resourcesPath,'app.asar','dsh','node_modules','@deepseek-ai');
  for(const pkg of ['dsh-user-approval','dsh-sandbox','dsh-tools']){
    const meta=JSON.parse(readFileSync(join(base,pkg,'package.json'),'utf8'));
    if(meta.version!=='0.3.0-rc.4')throw Error('Unsupported native approval integration');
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
  installBridge(ctx,expected,(message,signal)=>new Promise(resolve=>{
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
  }));
  process.send({type:'ready',bridge:'native'});
}
