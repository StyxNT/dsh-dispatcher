// Worker reports are untrusted statements. Store only checks and discrepancies
// as metadata. Do not run commands from a report or infer lead acceptance.
const formats={
  investigate:'Include sources (array of file:line or experimental references) and hypotheses (array).',
  review:'Include findings (array of objects with severity, location, impact, evidence). Use [] for no findings.',
  implement:'Include changedFiles (repo-relative string array) and checks (array of {command,exitCode}).',
  test:'Include changedFiles (repo-relative string array) and checks (array of {command,exitCode}).'
};
export function reportPrompt(role){
  return 'Unless the assignment requires another output format, return one JSON object with outcome (completed, partial or blocked), summary (string), skipped, risks and blockers (string arrays). '+formats[role];
}
const strings=a=>Array.isArray(a)&&a.every(x=>typeof x==='string'&&x.trim());
export function audit(job){
  const flags=[];
  const flag=x=>{if(!flags.includes(x))flags.push(x);};
  if(job.truncated)flag('truncated');
  let r;
  try{
    r=JSON.parse(job.answer.trim().replace(/^```(?:json)?\s*/i,'').replace(/\s*```$/,''));
    if(!r||Array.isArray(r)||typeof r!=='object')throw Error();
  }catch{return {structured:false,flags:[...flags,'unstructured']};}
  const outcome=['completed','partial','blocked'].includes(r.outcome)?r.outcome:'unknown';
  if(typeof r.summary!=='string'||!r.summary.trim()||![r.skipped,r.risks,r.blockers].every(strings))flag('invalid_report');
  if(outcome!=='completed'||r.blockers?.length)flag('incomplete');
  if(r.skipped?.length)flag('skipped');
  if(job.role==='investigate'&&(!strings(r.sources)||!r.sources.length||!strings(r.hypotheses)))flag('missing_sources');
  if(job.role==='review'&&(!Array.isArray(r.findings)||r.findings.some(f=>
    ![f?.severity,f?.location,f?.impact,f?.evidence].every(v=>typeof v==='string'&&v.trim()))))flag('invalid_findings');
  if(job.base||job.role==='test'){
    const actual=new Set(job.files??[]);
    if(!strings(r.changedFiles)||actual.size!==r.changedFiles.length||new Set(r.changedFiles).size!==actual.size||
       r.changedFiles.some(f=>!actual.has(f)))flag('files_mismatch');
  }
  if(['test','implement'].includes(job.role)||job.requiredChecks?.length){
    if(!Array.isArray(r.checks)||!r.checks.length)flag('missing_checks');
    else for(const c of r.checks){
      if(typeof c?.command!=='string'||!c.command.trim()||!Number.isInteger(c.exitCode))flag('invalid_check');
      else if(c.exitCode!==0)flag('nonzero_check');
    }
    if(job.requiredChecks?.some(name=>!Array.isArray(r.checks)||r.checks.findLast(c=>c?.command===name)?.exitCode!==0))
      flag('missing_required_check');
  }
  return {structured:true,outcome,flags};
}
