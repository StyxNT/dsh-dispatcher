import {lstatSync,mkdirSync,readFileSync,renameSync,unlinkSync,writeFileSync} from 'node:fs';
import {homedir} from 'node:os';
import {dirname,join,resolve} from 'node:path';
import {randomUUID} from 'node:crypto';

const start='<!-- dsh-dispatcher:begin -->', end='<!-- dsh-dispatcher:end -->';
const fields={
  model:v=>typeof v==='string' && /^[a-zA-Z][\w.-]{0,79}$/.test(v) && !/^(?:null|true|false|yes|no|on|off)$/i.test(v),
  reasoningEffort:v=>typeof v==='string' && /^[a-z][a-z0-9_-]{0,31}$/.test(v),
  workMode:v=>['auto','direct','worktree'].includes(v),
  approval:v=>['strict','tiered','graded','supervised'].includes(v)
};
function check(data,nullable=false){
  if(!data||typeof data!=='object'||Array.isArray(data))throw Error('Expected dispatcher settings object');
  for(const [k,v] of Object.entries(data)){
    if(!Object.hasOwn(fields,k)||!(nullable&&v===null)&&!fields[k](v))
      throw Error('Invalid dispatcher setting. Check model, reasoningEffort, workMode and approval');
  }
  return data;
}

function readLayer(dir){
  const files=['AGENTS.md','AGENT.md'].map(name=>join(dir,name));
  const file=files.find(f=>lstatSync(f,{throwIfNoEntry:false}))??files[0];
  const stat=lstatSync(file,{throwIfNoEntry:false});
  if(stat&&!stat.isFile())throw Error('Expected a regular instructions file: '+file);
  const text=stat?readFileSync(file,'utf8'):'';
  const from=text.indexOf(start), to=text.indexOf(end);
  const layer={file,text,mode:stat?.mode,settings:{},from,to};
  if(from===-1&&to===-1)return layer;
  if(from<0||to<from||from!==text.lastIndexOf(start)||to!==text.lastIndexOf(end))
    throw Error('Conflicting dispatcher markers in '+file);
  const match=[...text.slice(from+start.length,to).matchAll(/^DSH 默认设置：\x60(.+)\x60\r?$/gm)];
  if(match.length!==1)throw Error('Missing or repeated dispatcher settings in '+file);
  try{layer.settings=check(JSON.parse(match[0][1]));}
  catch{throw Error('Invalid dispatcher settings in '+file);}
  return layer;
}

function layers(workspace){
  const global=readLayer(resolve(process.env.CODEX_HOME||join(homedir(),'.codex')));
  const project=readLayer(workspace);
  return {global,project};
}

export function defaults(workspace,approval){
  const {global,project}=layers(workspace);
  return {model:'deepseek-flash',reasoningEffort:'max',workMode:'auto',approval,
    ...global.settings,...project.settings};
}

export function modelOptions(spec){
  const {model,reasoningEffort}=check({model:spec.model,reasoningEffort:spec.reasoningEffort});
  return {model,reasoningEffort,preset:model.replace(/^deepseek-/,'')+'-'+reasoningEffort};
}

function render(layer,updates){
  const {text,from,to}=layer;
  if(text.includes('\uFFFD')||text.includes('\0'))throw Error('Expected UTF-8 instructions');
  const settings={...layer.settings,...check(updates,true)};
  for(const k in settings)if(settings[k]===null)delete settings[k];
  const before=from<0?text:text.slice(0,from);
  const after=from<0?'':text.slice(to+end.length);
  const template=readFileSync(new URL('../references/auto.md',import.meta.url),'utf8')
    .split(/^### /m)[0].trim().replaceAll('\r\n','\n');
  const existing=/^\uFEFF?## 开发任务委派\s*$/m.test(before+after);
  const lines=[start];
  if(!existing)lines.push(template);
  lines.push('','DSH 默认设置：`'+JSON.stringify(settings)+'`','');
  lines.push('派工时由 dsh-dispatcher 读取默认设置。单次明确要求优先，项目设置逐项覆盖全局。只读任务默认 direct 和 strict。',end);
  const nl=text.includes('\r\n')?'\r\n':'\n';
  const separator=from<0&&before?(before.endsWith('\n')?nl:nl+nl):'';
  const next=before+separator+lines.join('\n').replaceAll('\n',nl)+(from<0?nl:after);
  return {...layer,settings,next};
}

function save({file,text,next,mode}){
  mkdirSync(dirname(file),{recursive:true});
  if(mode===undefined)return writeFileSync(file,next,{flag:'wx',mode:0o600});
  const temp=file+'.'+randomUUID();
  writeFileSync(temp,next,{flag:'wx',mode});
  try{
    if(!lstatSync(file).isFile()||readFileSync(file,'utf8')!==text)throw Error('Instructions changed during setup');
    renameSync(temp,file);
  }catch(e){unlinkSync(temp);throw e;}
}

export function configure(workspace,request,apply=false){
  const entries=layers(workspace);
  if(!request||typeof request!=='object'||Array.isArray(request)||
     Object.keys(request).some(key=>!Object.hasOwn(entries,key)))throw Error('Expected global or project settings');
  if(entries.global.file===entries.project.file)throw Error('Choose a project separate from global instructions');
  for(const [scope,updates] of Object.entries(request))entries[scope]=render(entries[scope],updates);
  const result={apply};
  for(const [scope,entry] of Object.entries(entries)){
    const {file,text,settings,next}=entry;
    const changed=next!==undefined&&next!==text;
    if(apply&&changed)save(entry);
    result[scope]={file,settings,changed};
    if(changed&&!apply)result[scope].preview=next.slice(next.indexOf(start),next.indexOf(end)+end.length);
  }
  result.overrides={...entries.global.settings,...entries.project.settings};
  return result;
}
