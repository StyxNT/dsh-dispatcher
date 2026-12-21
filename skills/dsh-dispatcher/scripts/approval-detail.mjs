import { sanitizeText } from './dialogue.mjs';

// The ledger stores previews, never the raw IPC payload or file contents.
function preview(value, limit) {
  if (typeof value !== 'string' || value.length > 8192) return;
  const text = sanitizeText(value).replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g,' ').trim();
  if (!text || /(?:\.env\b|\.ssh\b|credential|private.key|authorization|password|passwd|secret|token(?!iz(?:er|ation)\b)|api[_-]?key|cookie|bearer\b|--?auth\b|--?pwd\b|[?&]\w+=|[a-z0-9_+/=-]{40,}|-----BEGIN|密码|密钥|令牌)/i.test(text)) return;
  return text.length > limit ? text.slice(0,limit-1).replace(/[\ud800-\udbff]$/,'')+'…' : text;
}

export function operationOf(tool,action) {
  const args=JSON.parse(action);
  const lines=[];
  function add(label,value) {
    const safe=preview(value,400);
    if(safe)lines.push(label+' · '+safe);
  }
  if (tool==='apply_patch' && typeof args.input==='string') {
    for(const line of args.input.split(/\r?\n/)){
      const match=/^\*\*\* (Update File|Add File|Delete File|Move to): (.+)$/.exec(line);
      if(match)add(match[1],match[2]);
    }
  } else {
    if(['pwsh','bash','shell','exec','terminal','command','run_command'].includes(tool))
      add('命令',args.command);
    add('目标',args.file_path??args.path);
    add('目录',args.workdir??args.cwd);
    if(['glob','grep','search'].includes(tool))add('匹配',args.pattern);
    if(tool==='write' && typeof args.content==='string')lines.push('写入 '+Array.from(args.content).length+' 字符');
  }
  return preview(lines.join('  ·  '),640);
}

export function reviewDetail(operation,verdict={}) {
  const {risk,decision}=verdict;
  const detail={};
  const safe=preview(operation,640);
  if(safe)detail.operation=safe;
  if(decision==='allow' && ['low','medium'].includes(risk))detail.decision=decision;
  if(decision==='deny' && ['medium','high'].includes(risk)){
    detail.decision=decision;
    const reason=preview(verdict.reason,600);
    if(reason)detail.reason=reason;
  }
  return detail;
}

// Join by private request ID, not event order. Never return IDs to the browser.
export function attachDetails(history,events) {
  const byId=new Map();
  for(const e of events){
    if(!byId.has(e.id))byId.set(e.id,{});
    if(e.detail && typeof e.detail==='object'){
      Object.assign(byId.get(e.id),reviewDetail(e.detail.operation,{
        risk:e.risk,decision:e.detail.decision,reason:e.detail.reason
      }));
    }
  }
  // approvalHistory groups validated events in first-seen order.
  if(byId.size!==history.length)return;
  let i=0;
  for(const detail of byId.values())Object.assign(history[i++],detail);
}
