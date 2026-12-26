import {setupTrees} from './trees.mjs';
import {setupOverview,reviewNotes} from './overview.mjs';
import {setupSplitter} from './splitter.mjs';
import {phase,group,viewOf,parentOf} from './filter.mjs';
import {visibleApprovals,approvalSummary,approvalStatus,APPROVAL_ACTOR_LABELS,APPROVAL_STAGE_LABELS,approvalModeLabel,approvalModeTitle,isApprovalMode,isLegacyApproval,approvalBadges,leadLabel} from './approvals.mjs';
import {parseReport,formatValue} from './report.mjs';
const $=id=>document.getElementById(id);
const labels={running:'运行中',pending:'待验收',accepted:'已通过',rechecked:'已复核通过',revise:'待返工',
  interrupted:'已中断',cancelled:'已停止',failed:'失败',timeout:'已超时'};
const roles={investigate:'只读调查',review:'独立审查',implement:'代码实现',test:'测试开发'};
const tools={read:'读取文件',edit:'编辑文件',write:'写入文件',glob:'查找文件',grep:'检索内容',pwsh:'执行命令',bash:'执行命令',apply_patch:'应用修改',ls:'列出目录',tool:'调用工具'};
const glyphs={
 branch:'M5 3v13q0 2 2 2h5M5 7h7M13 4h8v6h-8zM13 15h8v6h-8z',
 expand:'M9 4H4v5M15 4h5v5M4 15v5h5M20 15v5h-5',
 shrink:'M4 9h5V4M20 9h-5V4M9 20v-5H4M15 20v-5h5',
 folder:'M3 6V4h7l2 3h9v13H3zM3 10h18', search:'M16 16l5 5M18 10a8 8 0 1 1-16 0 8 8 0 0 1 16 0',
 refresh:'M20 10a8 8 0 1 0-1 7M20 4v6h-6', down:'M6 9l6 6 6-6',
 issue:'M12 7v6M12 17v.1M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0',
 accepted:'M8 12l3 3 5-6M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0',
 running:'M12 3a9 9 0 1 1-9 9M4 8l.5-1M8 4l1-.5M10 9l5 3-5 3z',
 run:'M9 5l11 7-11 7z', review:'M9 4H5v17h14V4h-4M9 2h6v5H9zM8 14l3 3 5-6',
 check:'M5 12l4 4L19 6', total:'M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h6v6h-6z',
 read:'M6 3h9l4 4v14H6zM14 3v5h5M9 12h6M9 16h4',
 edit:'M4 20l5-1L21 7l-5-5L4 14zM13 5l5 5', shell:'M4 6l6 6-6 6M12 18h8',
 clock:'M12 7v5l4 2M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0',
 warn:'M12 6v8M12 18v.2'
};
function icon(name){
 const svg=document.createElementNS('http://www.w3.org/2000/svg','svg');
 svg.setAttribute('viewBox','0 0 24 24');
 const path=document.createElementNS(svg.namespaceURI,'path');
 Object.entries({d:glyphs[name],fill:'none',stroke:'currentColor','stroke-width':'1.85','stroke-linecap':'round','stroke-linejoin':'round'}).forEach(([k,v])=>path.setAttribute(k,v));
 svg.append(path);return svg;
}
function el(tag,cls='',text=''){
 const n=document.createElement(tag);n.className=cls;n.textContent=text;return n;
}
const fmt=n=>n==null?'—':n.toLocaleString('zh-CN');
const time=date=>new Date(date).toLocaleTimeString('zh-CN',{hour12:false});
function duration(j){
 const ms=Math.max(0,(j.finished?Date.parse(j.finished):Date.now())-Date.parse(j.started));
 if(j.status==='interrupted'&&!j.finished)return '—';
 if(ms<60000)return (ms/1000).toFixed(1)+' 秒';
 return Math.floor(ms/60000)+' 分 '+Math.floor(ms/1000%60)+' 秒';
}

function badge(j){
 const state=phase(j);
 const label=el('span','badge '+group(j),j.cancelling?'停止中':labels[state]||'未知');
 if(state==='rechecked')label.title='原始执行失败，主代理已复核通过';
 return label;
}
function waitingLabel(stages){
 const safe=Array.isArray(stages)?['lead','user'].filter(stage=>stages.includes(stage)):[];
 return safe.length===2?'待主代理/用户':safe[0]==='lead'?'待主代理':safe[0]==='user'?'待用户':'';
}
async function api(path,opts={}){
 const r=await fetch('/api/tasks'+path,{...opts,headers:{'X-Dispatcher':'local',...opts.headers},signal:AbortSignal.timeout(9000)});
 if(!r.ok)throw Error(String(r.status));
 return r.json();
}

let all=[], selected='', filter='all', tab='dialogue', round='', current, replayTimer;
let lastList='',lastDetail='',lastDiff='',version=0,busy=false,loaded=false;
let workspace='',parentTask='',target=location.hash.slice(1), names=new Map(), lastDialogue='';
const storage={
 get(k){try{return localStorage.getItem('dispatch.'+k)||''}catch{return ''}},
 set(k,v){try{localStorage.setItem('dispatch.'+k,v)}catch{/* Preferences are optional. */}}
};
const stages=[['all','全部','total'],['running','运行中','running'],['pending','待验收','review'],['accepted','已通过','accepted'],['issues','需关注','issue']];
setupSplitter(document.querySelector('.layout'), $('splitter'));
const hostLabel=el('span','host-permissions');
$('meta').after(hostLabel);
const dshModeBadge=el('span','approval-mode dsh-mode');
const reviewModeBadge=el('span','approval-mode review-mode');
const policyModeBadge=el('span','approval-mode policy-mode');
$('name').after(dshModeBadge,reviewModeBadge,policyModeBadge);
function showApprovalMode(mode,permission,approvalVersion){
 const badges=approvalBadges(mode,permission,approvalVersion);
 for(const [node,data] of [[dshModeBadge,badges.permission],[reviewModeBadge,badges.review],[policyModeBadge,badges.policy]]){
  node.textContent=data.text;
  node.title=data.title;
  node.dataset.mode=data.mode;
  if(data.permission)node.dataset.permission=data.permission;
  node.classList.toggle('unknown',data.unknown);
 }
}
function focusReader(active){
 const button=$('focus'), label=active?'退出专注':'专注阅读';
 document.body.classList.toggle('reading',active);
 button.setAttribute('aria-pressed',String(active));
 button.setAttribute('aria-label',label);
 button.title=active?'退出专注 (Esc)':label;
 button.replaceChildren(icon(active?'shrink':'expand'),el('span','',label));
}
focusReader(false);
$('focus').onclick=()=>focusReader(!document.body.classList.contains('reading'));
document.addEventListener('keydown',e=>{
 if(e.key==='Escape'&&!document.querySelector('dialog[open]')&&document.body.classList.contains('reading')){
   focusReader(false);$('focus').focus();
 }
});
function address(){
 const url='/'+(selected?'#'+selected+'/'+tab:'');
 if(location.search+location.hash!==url.slice(1))history.replaceState(null,'',url);
}
workspace=storage.get('workspace');
parentTask=storage.get('parentTask');
$('parentFilter').prepend(icon('branch'));$('parentFilter').append(icon('down'));
$('parentLink').onclick=()=>{
 if(!current?.parentId)return;
 workspace='';parentTask=current.parentId;filter='all';$('search').value='';update();
};
$('folder').prepend(icon('folder'));$('folder').append(icon('down'));
document.querySelector('.search').prepend(icon('search'));
$('refresh').append(icon('refresh'));
for(const [status,title,sym] of stages){
 const b=el('button',status);
 b.dataset.filter=status;
 b.append(icon(sym),el('span','',title),el('b','','—'));
 b.onclick=()=>{filter=status;update()};
 $('filters').append(b);
}
function keepVisible(){
 const list=$('jobs'), b=list.querySelector('.selected');
 if(!b||!list.clientHeight)return;
 const d=b.getBoundingClientRect(), box=list.getBoundingClientRect();
 if(d.top<box.top)list.scrollTop+=d.top-box.top;
 else if(d.bottom>box.bottom)list.scrollTop+=d.bottom-box.bottom;
}
function selectRow(id){
 if(selected===id)return;
 selected=id;round='';if(tab==='diff')tab='dialogue';
 clearDetail();
}
function update(id){
 if(!loaded)return;
 version++;
 if(id)selectRow(id);
 renderList();refresh();
}
$('includeArchived').onchange=()=>update();
setupOverview($,el,api,()=>current,roles,fmt);
function renderList(){
 const visible=all.filter(j=>!j.archived||$('includeArchived').checked);
 const state=viewOf(visible,{workspace,parent:parentTask,query:$('search').value,filter,selected});
 const {workspaces,parents,counts,rows}=state;
 parentTask=state.parent;
 storage.set('parentTask',parentTask);
 workspace=state.workspace;
 storage.set('workspace',workspace);
 selectRow(state.selected);
 address();
 const key=JSON.stringify([workspaces,workspace,parents,parentTask,counts,filter,rows,selected]);
 if(key===lastList)return;
 lastList=key;
 const options=JSON.stringify(workspaces);
 if($('workspace').dataset.options!==options){
   $('workspace').dataset.options=options;
   $('workspace').replaceChildren(new Option('全部工作区 ('+workspaces.length+')',''),
     ...workspaces.map(w=>new Option(w.label+' · '+w.count+' 项任务',w.id)));
   names=new Map(workspaces.map(w=>[w.id,w.label]));
   lastDetail='';
 }
 $('workspace').value=workspace;
 $('workspace').title=$('workspace').selectedOptions[0].text;
 const parentSelect=$('parentTask'), parentOptions=JSON.stringify(parents);
 if(parentSelect.dataset.options!==parentOptions){
   parentSelect.dataset.options=parentOptions;
   parentSelect.replaceChildren(new Option('全部主任务',''),
     ...parents.map(p=>new Option(p.label+' · '+p.count+' 项',p.id)));
 }
 parentSelect.value=parentTask;
 parentSelect.title=parentSelect.selectedOptions[0].text;
 $('parentFilter').classList.toggle('filtered',!!parentTask);
 $('total').textContent=rows.length;
 for(const b of $('filters').children){
   b.setAttribute('aria-pressed',filter===b.dataset.filter);
   b.querySelector('b').textContent=counts[b.dataset.filter];
 }
 const previous=$('jobs').contains(document.activeElement)?document.activeElement.dataset.id:null;
 $('jobs').replaceChildren(...rows.map(j=>{
   const b=el('button','job'+(j.id===selected?' selected':''));
   b.dataset.id=j.id;
   b.setAttribute('aria-current',String(j.id===selected));
   const name=names.get(j.workspaceId)||j.project;
   const title=el('strong','',(j.archived?'[归档] ':'')+j.title), project=el('span','repo');
   const context=j.parentTitle&&!parentTask ? (workspace?j.parentTitle:name+' / '+j.parentTitle) : name;
   project.append(el('span','',context));
   const wait=waitingLabel(j.approvalWaiting);
   if(wait){
     const hint=el('span','approval-wait',wait);
     hint.title=wait==='待主代理'?'等待主代理审批':wait==='待用户'?'等待用户审批':'等待主代理或用户审批';
     title.prepend(hint);
   }
   project.prepend(icon(j.parentTitle&&!parentTask&&workspace?'branch':'folder'));
   const date=new Date(j.started).toLocaleDateString('zh-CN',{month:'numeric',day:'numeric'})+' '+time(j.started).slice(0,5);
   b.title=[j.title,name,j.parentTitle,j.id].filter(Boolean).join(' · ');
   b.append(title,project,el('span','role',roles[j.role]||j.role),el('span','calls',fmt(j.tools)+' 次调用'),el('time','',date),badge(j));
   b.onclick=()=>update(j.id);
   return b;
 }));
 if(previous)($('jobs').querySelector('[data-id="'+previous+'"]')||$('jobs').querySelector('.selected')||$('workspace')).focus({preventScroll:true});
 const pick=$('pick');
 pick.replaceChildren(...rows.map(j=>new Option(j.title+' · '+(names.get(j.workspaceId)||j.project)+' · '+(labels[phase(j)]||'未知'),j.id)));
 pick.value=selected;
 $('queue').hidden=!selected;
 $('splitter').hidden=!selected;
 if(!selected)focusReader(false);
 $('empty').hidden=!!selected;
 if(!selected){
   $('detail').hidden=true;
   $('empty').replaceChildren(el('h2','',all.length?'没有匹配的任务':'等待第一条派工'));
   if(all.length){
     const b=el('button','ts-button','清除筛选');
     b.onclick=()=>{$('includeArchived').checked=true;workspace='';parentTask='';filter='all';$('search').value='';update();$('workspace').focus()};
     $('empty').append(b);
   }
 }
 keepVisible();
}
function item(at,title,desc,mark,sym,note=''){
 const row=el('div','evt'),dot=el('div','mark '+mark),txt=el('div','txt');
 dot.append(icon(sym));txt.append(el('strong','',title));
 if(desc)txt.append(el('div','detail',desc));
 row.append(el('time','time',time(at)),dot,txt,el('span','note',note));return row;
}
function toolRow(e,j){
   const err=e.status==='error', finished=!!e.finished;
   const name=tools[e.tool]||e.tool;
   return item(e.at,name,[e.detail==='[hidden]'?'已隐藏敏感路径':e.detail,e.output].filter(Boolean).join(' · '),
     err?'err':finished?'':'live',e.tool==='read'?'read':/edit|write|patch/.test(e.tool)?'edit':'shell',
     err?'出错':finished?'已返回':j.status==='running'?'执行中':'无回执');
}
function timeline(j){
 const rows=[item(j.started,j.attempt===1?'主代理派发任务':'主代理续派第 '+j.attempt+' 轮',j.writable?(j.workMode==='direct'?'原目录 · 可写':'独立 Git 工作区 · 可写'):'只读模式','live','run')];
 if(j.tools>j.events.length)rows.push(item(j.started,'有 '+(j.tools-j.events.length)+' 次调用未保留明细','仅展示本轮已采集的最近 160 条操作。','','clock'));
 for(const e of j.events)rows.push(toolRow(e,j));
 if(j.finished||j.status==='interrupted'){
   const ok=j.status==='reported';
   rows.push(item(j.finished||j.events.at(-1)?.finished||j.events.at(-1)?.at||j.started,ok?'DSH 已交付':labels[j.status],ok?
     (j.files.length?'变更：'+j.files.join('、'):'未记录文件变更'):(j.errorCode||j.reason||'请在本机查看任务结果'),ok?'done':'err',ok?'check':'warn',
     j.exitCode!=null?'退出码 '+j.exitCode:''));
   if(j.reviewedAt)rows.push(item(j.reviewedAt,j.review==='accept'?(j.status==='failed'?'主代理复核通过':'主代理验收通过'):'主代理要求返工','',j.review==='accept'?'done':'live','review'));
 } else rows.push(item(j.events.at(-1)?.finished||j.events.at(-1)?.at||j.started,j.cancelling?'请求停止中':'等待后续事件','', 'live','clock'));
 return rows;
}
function renderUsage(j){
 const u=j.usage||{};
 const pct=(part,total)=>part==null||!total?'—':(100*part/total).toFixed(1)+'%';
 const speed=u.elapsedMs>0&&u.timedOutput!=null?(1000*u.timedOutput/u.elapsedMs).toFixed(1)+' t/s':'—';
 const hit=pct(u.cacheRead,u.cacheInput);
 const used=u.window?pct(u.context,u.window):fmt(u.context);
 const tooltip='查看本轮输入、输出和用量明细';
 const metrics=[['耗时',duration(j)],['工具',fmt(j.tools)],['Token',fmt(j.tokens),tooltip],
   ['生成速度',speed,'估算值，含请求等待，排除工具耗时'],['缓存命中率',hit,'缓存读取量占已上报输入量的比例'],
   ['上下文',used,u.window?'最近一步估算占用 '+fmt(u.context)+' / '+fmt(u.window):'最近一步的输入和输出 Token 总数']];
 $('summary').replaceChildren(...metrics.map(([title,n,hint])=>{
   const link=title==='Token';
   const r=el(link?'button':'div','counts');
   if(hint)r.title=hint;
   r.append(el('span','',title),el('b','',n));
   if(link){
     r.setAttribute('aria-haspopup','dialog');
     r.setAttribute('aria-label','本轮 Token '+n+'，查看用量明细');
     r.append(icon('down'));
     r.onclick=()=>$('usageInfo').showModal();
   }
   return r;
 }));
 $('usageTitle').textContent='第 '+j.attempt+' 轮用量';
 const pairs=[['已报 Token',fmt(j.tokens)],['输入（含缓存）',fmt(u.input)],['输出',fmt(u.output)],
   ['平均生成速度（估算）',speed],['缓存命中率',hit],
   ['缓存读取 / 可统计输入',fmt(u.cacheRead)+' / '+fmt(u.cacheInput)],
   ['上下文用量（估算）',used],['最近一步 / 预设窗口',fmt(u.context)+' / '+fmt(u.window)]];
 if(j.reviewTokens!=null)pairs.push(['额外审查 Token（已报）',fmt(j.reviewTokens)]);
 $('usageData').replaceChildren(...pairs.flatMap(([key,n])=>[el('dt','',key),el('dd','',n)]));
}
function fill(j,latest){
 current=j;
 $('detail').hidden=false;$('empty').hidden=true;
 const key=JSON.stringify([j,latest.attempt,round,tab]);
 if(key!==lastDetail){
  lastDetail=key;
  $('project').textContent=(names.get(j.workspaceId)||j.project)+'   /   '+roles[j.role]+(latest.attempt<=1?'   /   第 1 轮':'');
  if(j.writable)$('project').textContent+=j.workMode==='direct'?'   /   原目录':'   /   独立工作树';
  if(j.writable&&j.requestedWorkMode==='auto')$('project').textContent+='（自动选择）';
  if(j.treeState)$('project').textContent+=j.treeState==='removed'?' · 工作树已回收'+(j.treeCommit?' · '+j.treeCommit.slice(0,8):''):j.treeState==='changes'?' · 有改动，保留工作树':' · 工作树待检查';
  $('name').textContent=j.title;
  $('overview').textContent=j.parentId?'主任务总览':'任务统计';
  showApprovalMode(j.approval,j.permission,j.approvalVersion);
  hostLabel.textContent=leadLabel(j.lead);
  hostLabel.title=j.lead?'主代理宿主权限快照（仅展示） · '+Object.values(j.lead).join(' / '):'主代理宿主权限未记录（不影响 DSH 沙箱与调度器策略）';
  $('parentLink').hidden=!j.parentId;
  $('parentLink').replaceChildren(icon('branch'),el('span','',j.parentTitle||''));
  $('parentLink').title='查看此主任务在全部工作区的派工 · '+(j.parentTitle||'');
  $('badge').replaceChildren(badge(j));
  const model=j.model==='deepseek-flash'?'DeepSeek Flash':j.model;
  const preset=model?model+' · '+j.reasoningEffort:j.preset==='flash-max'?'DeepSeek Flash · max':'';
  $('meta').textContent=j.id+'  ·  '+new Date(j.started).toLocaleString('zh-CN',{hour12:false})+(preset?'  ·  '+preset:'');
  const kind={rework:'返工',continue:'继续开发',retry:'重试'}[j.roundKind];
  if(kind)$('meta').textContent+=' · '+kind;
  $('stop').hidden=j.status!=='running'||!!round;
  $('stop').disabled=!!j.cancelling;
  $('round').hidden=latest.attempt<=1;
  $('round').replaceChildren(...Array.from({length:latest.attempt},(_,n)=>new Option('第 '+(latest.attempt-n)+' 轮',n?String(latest.attempt-n):'')));
  $('round').value=round;
  renderUsage(j);
  $('replay').hidden=tab!=='flow'||j.status==='running';
  $('body').setAttribute('aria-label',tab==='dialogue'?'派工对话':tab==='diff'?'代码变更':'执行记录');
  document.querySelectorAll('[data-tab]').forEach(b=>{b.classList.toggle('active',b.dataset.tab===tab);b.setAttribute('aria-pressed',b.dataset.tab===tab)});
  if(tab==='flow'&&!replayTimer){
    const area=$('body'), follow=area.scrollHeight-area.clientHeight-area.scrollTop<70;
    area.replaceChildren(...timeline(j));
    if(follow&&j.status==='running')area.scrollTop=area.scrollHeight;
  }
 }
 if(j.status==='running')$('summary').querySelector('b').textContent=duration(j);
}
function drawDiff(files){
 const key=JSON.stringify(files);
 if(lastDiff===key)return;
 // Preserve only files the user opened in the current diff during polling.
 const open=new Set([...$('body').querySelectorAll('details.patch[open]')].map(box=>box.dataset.file));
 lastDiff=key;
 $('body').replaceChildren(...files.map(f=>{
  const box=el('details','patch'),pre=el('pre');
  box.dataset.file=f.file;
  box.open=open.has(f.file);
  const lines=f.text.split('\n');
  for(const line of lines)pre.append(el('span',line.startsWith('+')?'plus':line.startsWith('-')?'minus':line.startsWith('@@')?'hunk':'',line||' '));
  box.append(el('summary','',f.file+(f.truncated?' · 已截断':'')),pre);return box;
 }));
 if(!files.length)$('body').append(el('div','empty','当前工作区没有可预览的变更'));
}
// Only create text and formatting nodes. No remote resources or executable markup.
function prose(text,cls='prose'){
 const box=el('div',cls);
 let code=null;
 for(const line of text.split(/\r?\n/)){
   if(/^\s*```/.test(line)){
     if(code){code=null;continue}
     code=el('pre');box.append(code);continue;
   }
   if(code){code.append(line+'\n');continue}
   const row=el('div',/^#{1,6} /.test(line)?'heading':'');
   for(const part of line.replace(/^#{1,6} /,'').split(/(`[^`\n]+`|\*\*[^*\n]+\*\*)/g)){
     if(part.length>2&&part.startsWith('`')&&part.endsWith('`'))row.append(el('code','',part.slice(1,-1)));
     else if(part.length>4&&part.startsWith('**')&&part.endsWith('**'))row.append(el('strong','',part.slice(2,-2)));
     else row.append(part);
   }
   if(!line)row.className='blank';
   box.append(row);
 }
 return box;
}
function reportItems(items){
 const list=el('ul','reportList');
 for(const item of items){
  const row=el('li');
  if(item.json)row.append(el('pre','reportValue',item.text));
  else row.textContent=item.text||'（空）';
  list.append(row);
 }
 return list;
}
function reportExtra(entries){
 const list=el('dl','reportExtra');
 for(const entry of entries)list.append(el('dt','',entry.key||'（空字段）'),el('dd','',entry.text||'（空）'));
 return list;
}
function reportField(label,value){
 const row=el('div','findingField');
 row.append(el('strong','',label),el('span','',value.formatted?value.text:(value.text||'（空）')));
 return row;
}
function reportCard(text){
 const model=parseReport(text);
 if(model.kind==='text')return prose(text);
 const box=el('div','prose report');
 if(model.kind==='malformed'){
  box.append(el('p','reportNote','回复不是合法 JSON 报告，以下按原文显示。'),el('pre','reportRaw',text));
  return box;
 }
 if(model.kind==='json'){
  box.append(el('p','reportNote','未识别的 JSON 内容，按格式化文本显示。'),el('pre','reportValue',formatValue(model.value)));
  const fold=el('details','reportSource');
  fold.append(el('summary','','查看原文'),el('pre','reportRaw',text));
  box.append(fold);
  return box;
 }
 const head=el('div','reportHead');
 if(model.outcome){
  const mark=el('span','reportOutcome '+model.outcome.tone,model.outcome.label);
  if(!model.outcome.known)mark.title='原始结果：'+formatValue(model.outcome.value);
  head.append(mark);
 }else head.append(el('span','reportOutcome unknown','结果状态未记录'));
 box.append(head);
 if(model.summary){
  const section=el('section','reportSection');
  section.append(el('h4','reportTitle','摘要'));
  section.append(model.summary.formatted?el('pre','reportValue',model.summary.text):prose(model.summary.text||'（空）','reportText'));
  box.append(section);
 }
 for(const [key,title] of [['blockers','阻塞项'],['risks','风险'],['skipped','跳过项']]){
  const items=model[key];
  if(!Array.isArray(items)||!items.length)continue;
  const section=el('section','reportSection');
  section.append(el('h4','reportTitle',title+'（'+items.length+'）'),reportItems(items));
  box.append(section);
 }
 if(Array.isArray(model.changedFiles)&&model.changedFiles.length){
  const section=el('section','reportSection');
  section.append(el('h4','reportTitle','变更文件（'+model.changedFiles.length+'）'));
  const list=el('ul','reportList reportFiles');
  for(const file of model.changedFiles){
   const row=el('li');
   if(file.json)row.append(el('pre','reportValue',file.text));
   else row.append(el('code','reportFile',file.text||'（空）'));
   list.append(row);
  }
  section.append(list);
  box.append(section);
 }
 if(Array.isArray(model.checks)&&model.checks.length){
  const section=el('section','reportSection');
  section.append(el('h4','reportTitle','验证命令（'+model.checks.length+'）'));
  const list=el('div','reportChecks');
  for(const check of model.checks){
   const row=el('div','reportCheck'),line=el('div','checkHead');
   line.append(el('span','checkExit '+check.tone,check.exitText),el('code','checkCommand',check.command));
   row.append(line);
   if(check.extra.length)row.append(reportExtra(check.extra));
   list.append(row);
  }
  section.append(list);
  box.append(section);
 }
 if(Array.isArray(model.findings)){
  const section=el('section','reportSection');
  section.append(el('h4','reportTitle','审查发现（'+model.findings.length+'）'));
  if(!model.findings.length)section.append(el('p','reportEmpty','未发现问题'));
  for(const finding of model.findings){
   const card=el('div','reportFinding');
   if(!finding.structured){
    card.append(el('pre','reportValue',finding.text));
    section.append(card);
    continue;
   }
   const line=el('div','findingHead');
   let hasHead=false;
   if(finding.severity){
    line.append(el('span','findingSeverity '+finding.severity.tone,finding.severity.label));
    hasHead=true;
   }
   if(finding.location){
    line.append(el('span','findingLocation',finding.location.formatted?finding.location.text:(finding.location.text||'（空）')));
    hasHead=true;
   }
   if(hasHead)card.append(line);
   if(finding.impact)card.append(reportField('影响',finding.impact));
   if(finding.evidence)card.append(reportField('证据',finding.evidence));
   if(finding.extra.length)card.append(reportExtra(finding.extra));
   section.append(card);
  }
  box.append(section);
 }
 for(const [key,title] of [['sources','依据来源'],['hypotheses','假设']]){
  const items=model[key];
  if(!Array.isArray(items)||!items.length)continue;
  const section=el('section','reportSection');
  section.append(el('h4','reportTitle',title+'（'+items.length+'）'),reportItems(items));
  box.append(section);
 }
 if(model.extra.length){
  const section=el('section','reportSection');
  section.append(el('h4','reportTitle','其他字段'),reportExtra(model.extra));
  box.append(section);
 }
 const fold=el('details','reportSource');
 fold.append(el('summary','','查看报告原文'),el('pre','reportRaw',text));
 box.append(fold);
 return box;
}
function messageCard(who,label,at,content,truncated,placeholder,asReport=false){
 const isLead=who==='主代理';
 const card=el('article','message '+(isLead?'lead':'dsh'));
 const head=el('div','msgHead'), avatar=el('span','avatar');
 avatar.append(icon(isLead?'shell':'read'));
 const title=el('strong','',who);
 head.append(title,el('span','',label));
 if(at)head.append(el('time','',time(at)));
 const body=el('div','msgBody');
 body.append(head,content?(asReport?reportCard(content):prose(content)):el('p','missing',placeholder));
 if(truncated)body.append(el('p','missing','内容过长，已截断。'));
 card.append(avatar,body);
 return card;
}
function activityCard(j,activity,previous){
 const blocks=activity?.blocks || [];
 if(!blocks.length&&!j.events.length)return null;
 const box=el('details','activity');
 const live=j.status==='running';
 box.dataset.phase=live?'live':'ended';
 box.open=previous?.dataset.phase===box.dataset.phase?previous.open:live;
 const summary=el('summary'), count=blocks.filter(b=>b.type==='thinking').length;
 summary.append('DSH 执行过程',el('span','',[
   count?count+' 段思考':'',j.tools?j.tools+' 次工具调用':''
 ].filter(Boolean).join(' · ')));
 box.append(summary);
 const offset=Math.max(0,j.tools-j.events.length);
 if(activity?.clipped||offset)box.append(el('p','missing','仅显示最近保留的记录。'));
 const expanded=new Set(Array.from(previous?.querySelectorAll('details[open]')||[],n=>n.dataset.key));
 let i=0;
 for(let n=0;n<=j.events.length;n++){
   while(i<blocks.length&&(blocks[i].after<=n+offset||n===j.events.length)){
     const b=blocks[i++],body=el('div','stepText',b.text+(b.truncated?'\n（内容已截断）':''));
     if(b.type==='thinking'){
       const fold=el('details','thought');
       fold.dataset.key=b.at+'-'+b.after+'-'+i;
       fold.open=expanded.has(fold.dataset.key);
       const header=el('summary');
       header.append('DSH 思考',el('time','',time(b.at)));
       fold.append(header,body);
       box.append(fold);
     }else box.append(body);
   }
   if(j.events[n])box.append(toolRow(j.events[n],j));
 }
 return box;
}
const targetLabels={'workspace-write':'申请工作区写入','danger-full-access':'申请单次完全访问'};
const riskLabels={low:'低风险',medium:'中风险',high:'高风险'};
const detailValue=value=>typeof value==='string'&&value.trim()?value:'未记录';
const decisionValue=value=>value==='allow'?'建议允许':value==='deny'?'建议拒绝':'未记录';
const verdictLabel=r=>{
 if(r.outcome==='inactive')return '已停止受理 · 无最终裁决';
 const status=approvalStatus(r), actor=APPROVAL_ACTOR_LABELS[r.by];
 return r.outcome==='pending'||!actor?status:actor+' · '+status;
};
const historyLabels={
 start:'DSH 开始自动审查',auto_allow:'DSH 建议允许',auto_ask:'DSH 未自动放行，交主代理复核',
 auto_deny:'DSH 判定高风险，拒绝执行',lead_wait:'等待主代理复核',escalate:'主代理转交用户确认',
 native_ask:'DSH 原生申请额外权限，交主代理审核',
 blocked:'调度器拦截高风险、异常或额外沙箱权限申请',unsafe:'申请参数无法安全展示，已拒绝',
 error:'审查或回执校验失败',expired:'审批超时，未放行',cancelled:'请求已取消'
};
function historySteps(r,mode,approvalVersion){
 const steps=el('ol','reviewSteps');
 const legacy=isLegacyApproval(mode,approvalVersion);
 for(const step of r.steps){
   const item=el('li');
   const t=el('time','',time(step.updated));
   t.dateTime=step.updated;t.title=new Date(step.updated).toLocaleString('zh-CN');
   let label=historyLabels[step.event];
   if(step.event==='start')label=mode==='sandbox'?'DSH 记录原生权限申请':r.target?'DSH 开始审查提权申请':legacy?'旧版 DSH 逐次自动审查':label;
   if(step.event==='auto_ask' && step.risk==='high' && mode==='graded')label='旧版规则下，DSH 判定高风险后交主代理复核';
   if(step.event==='native_ask' && r.target==='danger-full-access' && r.risk)label=mode==='tiered'&&approvalVersion===3?'AI 未放行，等待主代理复核':'单次完全访问必须由主代理复核';
   if(['allow','deny'].includes(step.event)){
     label=(step.by==='user'?'用户（主代理代录）':'主代理')+(step.event==='allow'?'批准本次调用':'拒绝本次调用');
   }
   if(step.event==='auto_allow' && r.by==='auto' && r.outcome==='allowed')label='DSH 自动批准本次调用';
   item.append(t,el('span','',label));
   const meta=step.event==='auto_ask'||step.event==='auto_allow'?riskLabels[step.risk]:'';
   if(meta)item.append(el('small','stepMeta',meta));
   steps.append(item);
 }
 return steps;
}
function approvalDetail(r,mode,approvalVersion,hasSteps){
 const box=el('div','approvalDetail');
 const facts=el('dl','approvalFacts');
 const line=(label,value)=>facts.append(el('dt','',label),el('dd','',value));
 line('操作摘要',detailValue(r.operation));
 line('AI 建议',decisionValue(r.decision));
 line('DSH 拒绝原因',r.decision==='allow'?'不适用':r.decision==='deny'&&!r.reason?'未提供或已隐藏':detailValue(r.reason));
 line('最终裁决',verdictLabel(r));
 box.append(facts,el('div','approvalProcessTitle','审批过程'));
 if(hasSteps)box.append(historySteps(r,mode,approvalVersion));
 else box.append(el('p','historyNote','未记录'));
 return box;
}
function approvalEmptyNote(mode,approvalVersion,unavailable){
 if(unavailable)return '本轮审批历史不可用，无法确认是否产生过审批记录。';
 if(!isApprovalMode(mode))return '审批模式未记录，本轮没有可展示的审批记录。';
 if(isLegacyApproval(mode,approvalVersion))return '旧版逐次 AI 审查模式下本轮无审批记录，或尚未产生需要审批的工具调用。';
 if(mode==='sandbox')return '仅审提权模式下普通工具不产生审批记录，仅原生提权申请交主代理审核。';
 if(mode==='strict')return '仅沙箱模式禁止提权且无自动审查，不会产生审批记录。';
 if(mode==='graded')return 'DSH 逐次审查工具调用。高风险直接拒绝。未放行的中风险和低、中风险的单次完全访问交主代理复核。';
 if(mode==='tiered')return '分级审批仅对原生提权请求触发 DSH AI 审查，普通工具不审，本轮尚无提权申请记录。';
 return '逐次确认由 DSH 审查每次工具调用，高风险直接拒绝，低、中风险交主代理复核。本轮暂无审批记录。';
}
function approvalCard(records,previous,tokens,mode,unavailable,approvalVersion){
 const list=Array.isArray(records)?records.filter(r=>r&&typeof r==='object'):[];
 const box=el('details','approvals');
 box.open=previous?.open===true;
 const summary=approvalSummary(list);
 if(!list.length){
   box.classList.add('approvalsEmpty');
   if(!previous)box.open=!!unavailable;
   const head=el('summary');
   head.append('权限审批',el('span','approvalNone',unavailable?'本轮审批历史不可用':'本轮无审批记录'));
   if(isApprovalMode(mode)){
     const tag=el('span','',approvalModeLabel(mode,approvalVersion));
     tag.title=approvalModeTitle(mode,approvalVersion);
     head.append(tag);
   }
   if(tokens!=null)head.append(el('span','',fmt(tokens)+' Token'));
   box.append(head,el('p','historyNote',approvalEmptyNote(mode,approvalVersion,unavailable)));
   return box;
 }
 const hasHistory=list.some(r=>Array.isArray(r.steps));
 const opened=new Map(Array.from(previous?.querySelectorAll('.reviewCall')||[],n=>[n.dataset.index,n.open]));
 const head=el('summary');
 head.append('权限审批',el('span','',(!hasHistory&&summary.total===80?'最近 ':'')+summary.total+' 条'));
 if(isApprovalMode(mode)){
   const tag=el('span','',approvalModeLabel(mode,approvalVersion));
   tag.title=approvalModeTitle(mode,approvalVersion);
   head.append(tag);
 }
 for(const stage of ['lead','user']){
   const count=summary.waiting[stage];
   if(count)head.append(el('span','approvalWait','等待'+(stage==='lead'?'主代理':'用户')+' '+count+' 项'));
 }
 if(summary.highDenied)head.append(el('span','approvalDenied','高风险自动拒绝 '+summary.highDenied+' 项'));
 const actors=['auto','lead','user','system'].filter(key=>summary.by[key]>0)
   .map(key=>APPROVAL_ACTOR_LABELS[key]+' '+summary.by[key]);
 if(actors.length)head.append(el('span','',actors.join(' · ')));
 if(tokens!=null)head.append(el('span','',fmt(tokens)+' Token'));
 box.append(head);
 const rows=el('div','approvalList');
 if(!hasHistory)box.append(el('p','historyNote',unavailable?'本轮历史不可用，仅显示最近的审批状态。':'旧版记录仅保留最后状态，未记录中间步骤。'));
 for(let i=list.length-1;i>=0;i--){
   const r=list[i];
   const call=el('details','reviewCall');
   call.dataset.index=String(i);
   call.open=opened.get(String(i))??(list.length===1 || r.stage==='lead' || r.stage==='user');
   const row=el('summary','approvalRow '+(r.outcome||''));
   const stamp=el('time','',time(r.updated));
   if(typeof r.updated==='string')stamp.dateTime=r.updated;
   stamp.title='更新 '+r.updated+' · 创建 '+r.at;
   const tool=typeof r.tool==='string'?r.tool:'';
   const name=el('strong','',(Object.hasOwn(tools,tool)?tools[tool]:tool)||'未知工具');
   name.title=tool;
   const target=targetLabels[r.target];
   if(target)name.append(el('span','risk',target));
   const risk=riskLabels[r.risk];
   if(risk)name.append(el('span','risk',risk));
   const state=el('span','approvalState '+(r.outcome||''),r.stage==='closed' ? verdictLabel(r) : approvalStatus(r));
   state.title='阶段：'+(APPROVAL_STAGE_LABELS[r.stage]||r.stage||'未知')+' · 处理者：'+(APPROVAL_ACTOR_LABELS[r.by]||r.by||'未知');
   const toggle=el('span','approvalToggle');
   toggle.append(el('span','toggleClosed','查看详情'),el('span','toggleOpen','收起'));
   row.append(stamp,name,state,toggle);
   call.append(row,approvalDetail(r,mode,approvalVersion,Array.isArray(r.steps)));
   rows.append(call);
 }
 box.append(rows);
 return box;
}
async function loadDialogue(path,j,v){
 const key=JSON.stringify([j.id,j.attempt,j.status,j.archived,round,j.finished,j.review,j.reviewedAt,j.activityVersion,j.events,j.cancelling,j.approvals,j.approval,j.permission,j.approvalVersion,j.reviewTokens,j.historyVersion,j.warnings,j.flags]);
 if(lastDialogue===key)return;
 const area=$('body');
 try{
   const d=await api(path+'/dialogue'+(round?'/'+round:''));
   if(v!==version)return;
   if(d.attempt!==j.attempt){lastDialogue='';area.textContent='任务轮次已更新，正在同步…';return}
   const cards=[messageCard('主代理',j.attempt===1?'派工指令':'续派反馈',j.started,
     d.request,d.requestTruncated,j.status==='running'?'正在读取派工指令…':'本轮未留存派工正文。')];
   const waiting=j.status==='running';
   const ended=area.dataset.live===j.id&&!waiting;
   const follow=area.dataset.live===j.id && area.scrollHeight-area.clientHeight-area.scrollTop<65;
   const activity=activityCard(j,d.activity,area.querySelector('.activity'));
   if(activity)cards.push(activity);
   if(j.activityError||j.activityVersion&&!d.activity)cards.push(el('p','missing','部分过程记录不可用，工具摘要和报告仍可查看。'));
   const previous=area.querySelector('.approvals');
   const scroll=previous?.querySelector('.approvalList')?.scrollTop||0;
   const visible=visibleApprovals(d.approvalHistory||j.approvals,j);
   const approvals=approvalCard(visible,previous,j.reviewTokens,j.approval,d.historyUnavailable,j.approvalVersion);
   if(approvals)cards.push(approvals);
   cards.push(messageCard('DSH',d.reply?'执行报告':waiting?'执行中':(j.status==='failed'?'执行失败':labels[phase(j)]||'未返回'),j.finished,
     d.reply,d.replyTruncated,waiting?(j.cancelling?'正在停止任务…':'等待 DSH 返回下一步…'):'本轮没有收到最终回复。',true));
   reviewNotes(el,cards,{...j,historical:!!round},d,time);
   if(!d.reviews?.length && j.review && j.reviewedAt){
     const review=el('div','decision '+(j.review==='accept'?'done':''));
     review.append(icon(j.review==='accept'?'accepted':'review'),el('strong','','主代理'+(j.review==='accept'?(j.status==='failed'?'复核通过':'验收通过'):'要求返工')),el('time','',time(j.reviewedAt)));
     cards.push(review);
   }
   const top=area.scrollTop;
   area.replaceChildren(...cards);
   const list=approvals?.querySelector('.approvalList');
   if(list)list.scrollTop=scroll;
   area.dataset.live=waiting?j.id:'';
   if(ended&&area.clientHeight<area.scrollHeight){
     const head=approvals?.querySelector('.approvalDenied') ? approvals : area.querySelector('.dsh');
     area.scrollTop+=head.getBoundingClientRect().top-area.getBoundingClientRect().top-12;
   }else area.scrollTop=follow&&waiting?area.scrollHeight:top;
   if(!d.historyUnavailable&&(d.request||!waiting))lastDialogue=key;
 }catch{
   if(v===version)area.textContent='暂时无法读取本轮对话，正在重试…';
 }
}
async function refresh(){
 if(busy)return;
 busy=true;const v=version;
 try{
   const list=await api('');
   if(v!==version)return;
   all=list;
   loaded=true;
   if(target){
     const [targetId,view,scope]=target.split('/');
     const linked=all.find(j=>j.id===targetId);
     if(linked){
        if(linked.archived)$('includeArchived').checked=true;
       if(workspace && workspace!==linked.workspaceId)workspace=linked.workspaceId;
       if(scope==='group' && linked.parentId){
         workspace='';parentTask=linked.parentId;
       }else if(parentTask && parentTask!==parentOf(linked))parentTask='';
       filter='all';$('search').value='';
       const next=['flow','diff'].includes(view)?view:'dialogue';
       if(next!==tab){clearDetail();tab=next}
       selectRow(targetId);tab=next;
     }
     target='';
   }
   renderList();
   $('connection').textContent='已连接';$('connection').className='ok';
   $('updated').textContent='更新于 '+time(Date.now());
   if(current&&current.id!==selected)clearDetail();
   if(!selected)return;
   const path='/'+selected, latest=all.find(j=>j.id===selected);
   const j=await api(path+(round?'/'+round:''));
   if(v!==version)return;
   if(current&&j.attempt!==current.attempt)clearDetail();
   fill(j,latest);
   if(tab==='dialogue')await loadDialogue(path,j,v);
   if(tab==='diff'){
     if(round||!j.writable){$('body').textContent=round?'仅最新轮次可预览当前工作区。':'只读任务没有独立工作区。';return;}
     if(j.treeState==='removed'){$('body').textContent='工作树已回收。派工对话与验收记录仍可查看。';return;}
     if(j.workMode==='direct'&&j.status==='running'){lastDiff='';$('body').textContent='任务结束后显示本轮原目录变更。';return;}
     try{const files=await api(path+'/diff');if(v===version)drawDiff(files);}
     catch{if(v===version){lastDiff='';$('body').textContent=j.workMode==='direct'?'本轮预览不可用，请在原目录核对。':'无法读取当前工作区，可能已清理。';}}
   }
 }catch{
   if(v!==version)return;
   if(!current){focusReader(false);$('empty').hidden=false;$('empty').textContent='数据暂时不可用，正在重试…'}
   $('connection').textContent='连接中断，正在重试';$('connection').className='bad';
 }finally{busy=false;if(v!==version)refresh();}
}
function stopReplay(){
 clearInterval(replayTimer);replayTimer=null;$('replay').classList.remove('playing');$('replay').textContent='回放';
}
function clearDetail(){
 $('body').dataset.live='';
 stopReplay();lastDetail='';lastDiff='';lastDialogue='';current=null;
 $('detail').hidden=true;$('empty').hidden=false;$('empty').textContent='正在加载任务…';
 $('body').textContent='';$('stop').hidden=true;
}
function reset(){
 $('body').dataset.live='';
 version++;stopReplay();lastDetail='';lastDiff='';lastDialogue='';current=null;
 address();
 $('body').textContent='加载中…';$('stop').hidden=true;$('replay').hidden=true;refresh();
}
$('replay').onclick=()=>{
 if(!current)return;
 if(replayTimer){stopReplay();$('body').replaceChildren(...timeline(current));return;}
 const rows=timeline(current);$('body').replaceChildren();
 $('replay').classList.add('playing');$('replay').textContent='停止回放';
 replayTimer=setInterval(()=>{
  $('body').append(rows.shift());$('body').scrollTop=$('body').scrollHeight;
  if(!rows.length)stopReplay();
 },Math.min(750,12000/rows.length));
};
$('round').onchange=e=>{round=e.target.value;reset()};
$('search').oninput=()=>update();
$('workspace').onchange=e=>{workspace=e.target.value;parentTask='';update()};
$('parentTask').onchange=e=>{parentTask=e.target.value;update()};
$('pick').onchange=e=>update(e.target.value);
window.addEventListener('hashchange',()=>{target=location.hash.slice(1);version++;refresh()});
$('refresh').onclick=()=>{lastDialogue='';refresh()};
for(const button of document.querySelectorAll('[data-tab]'))button.onclick=()=>{if(tab!==button.dataset.tab){tab=button.dataset.tab;reset()}};

$('stop').onclick=()=>{
 if(!current||current.status!=='running')return;
 const {id,title,started}=current;
 $('confirmName').textContent=title;
 $('yes').onclick=async()=>{
  if(!$('confirm').open)return;
  $('confirm').close();
  try{await api('/'+id+'/cancel',{method:'POST',headers:{'X-Started':started}});}
  catch{alert('停止请求未提交，任务可能已结束或切换轮次。');}
  refresh();
 };
 $('confirm').showModal();
};
$('back').onclick=()=>$('confirm').close();
let refreshTimer;
async function schedule(){
 clearTimeout(refreshTimer);
 await refresh();
 clearTimeout(refreshTimer);
 refreshTimer=setTimeout(schedule,document.hidden?30000:all.some(j=>j.status==='running')?1100:6000);
}
document.addEventListener('visibilitychange',schedule);
setupTrees($,el,refresh);
schedule();
