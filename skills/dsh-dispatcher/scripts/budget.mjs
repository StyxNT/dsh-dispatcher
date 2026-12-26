import {createHash} from 'node:crypto';

const limits=['maxElapsed','warnTokens','warnTools','repeat'];
export function budgetOf(budget){
  if(budget===undefined)return;
  if(!budget||typeof budget!=='object'||Array.isArray(budget)||Object.entries(budget).some(([k,n])=>
    !limits.includes(k)||!Number.isSafeInteger(n)||n<(k==='repeat'?2:1)))
    throw Error('Invalid budget: use positive integers for maxElapsed, warnTokens, warnTools and repeat (>=2)');
  return budget;
}

// Compare the actual input only in memory. Never persist arguments or their hashes.
export function monitor(job,now=Date.now){
  let last,run=0;
  const b=job.budget||{};
  return event=>{
    if(event?.type==='tool_call' && b.repeat){
      const hash=createHash('sha256').update(JSON.stringify([event.tool,event.input])).digest('hex');
      run=last===hash?run+1:1;
      last=hash;
    }
    let changed=false;
    for(const [key,n] of [['warnTools',job.tools],['warnTokens',job.tokens],
        ['repeat',run],['maxElapsed',(now()-Date.parse(job.started))/1000]]){
      if(b[key] && n>=b[key] && !job.warnings.includes(key)){
        job.warnings.push(key);
        changed=true;
      }
    }
    return changed;
  };
}
export const validWarning=key=>limits.includes(key);
