import {createHash} from 'node:crypto';
import {existsSync,mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {homedir} from 'node:os';
import {dirname,join} from 'node:path';
import {sanitizeText} from './dialogue.mjs';

// Local display metadata for the whole task, including all subsequent rounds.
// Never pass the parent identifier or label to the worker as part of its prompt.
export function validateParent(value){
  const {id,title}=value??{};
  if(typeof id!=='string'||!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(id)||
     typeof title!=='string'||!title.trim()||title.length>70||
     /[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/.test(title)||
     Object.keys(value).some(k=>k!=='id'&&k!=='title')||
     sanitizeText(title)!==title || sanitizeText(id)!==id)
    throw Error('Expected parent {id, title} with a short public title and a stable local ID');
  return {id,title:title.trim()};
}

export function attachParent(dir,parent){
  writeFileSync(join(dir,'parent.json'),JSON.stringify(parent),{mode:0o600,flag:'wx'});
}

const digest=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0,32);

// A Codex task is the entire thread. Only read the matching title in the local
// index, never session messages. Other hosts can provide their own stable key.
function indexedTitle(id,env){
  if(!/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(id))return;
  try {
    const file=join(env.CODEX_HOME||join(homedir(),'.codex'),'session_index.jsonl');
    const lines=readFileSync(file,'utf8').split('\n');
    for(let i=lines.length-1;i>=0;i--){
      if(!lines[i].includes(id))continue;
      try{
        const item=JSON.parse(lines[i]);
        if(item.id===id && typeof item.thread_name==='string')return item.thread_name;
      }catch{ /* Skip partial or invalid records. */ }
    }
  }catch{ /* Host index is optional. */ }
}

export function hostThread(env=process.env){
  const custom=env.DISPATCHER_THREAD_ID?.trim();
  const id=custom||env.CODEX_THREAD_ID?.trim();
  if(!id)return null;
  const key=digest([custom?'host':'codex',id]);
  const name=env.DISPATCHER_THREAD_TITLE||(!custom&&indexedTitle(id,env));
  const title=typeof name==='string'?sanitizeText(name).replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g,' ').trim().slice(0,160):'';
  return {key,title};
}

const linkPath=dir=>join(dir,'thread.json');
const titlePath=(root,key)=>join(dirname(root),'threads',key+'.json');

export function linkThread(root,dirs,thread,save){
  const {key,title}=thread;
  // Check every existing owner before attaching any historical tasks. Old
  // goal-level parent.json files stay intact for backwards compatibility.
  const missing=[];
  for(const dir of dirs){
    const path=linkPath(dir);
    if(!existsSync(path))missing.push(path);
    else if(JSON.parse(readFileSync(path,'utf8')).key!==key)
      throw Error('Task already belongs to another host thread');
  }
  if(title){
    const file=titlePath(root,key);
    mkdirSync(dirname(file),{recursive:true,mode:0o700});
    save(file,{title});
  }
  for(const path of missing)
    writeFileSync(path,JSON.stringify({key}),{mode:0o600,flag:'wx'});
}

export function parentView(dir){
  try{
    const link=linkPath(dir);
    if(existsSync(link)){
      const {key}=JSON.parse(readFileSync(link,'utf8'));
      if(typeof key!=='string'||!/^[0-9a-f]{32}$/.test(key))return {};
      let label='主任务 '+key.slice(0,8);
      try{
        const {title}=JSON.parse(readFileSync(titlePath(dirname(dir),key),'utf8'));
        if(typeof title==='string'&&title.trim())label=sanitizeText(title).slice(0,160);
      }catch{ /* The host may supply the public title later. */ }
      return {parentId:key,parentTitle:label};
    }
    const path=join(dir,'parent.json');
    if(!existsSync(path))return {};
    const {id,title}=validateParent(JSON.parse(readFileSync(path,'utf8')));
    return {parentId:digest(['manual',id]),parentTitle:title};
  }catch{
    return {};
  }
}
