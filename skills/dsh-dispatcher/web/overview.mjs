export function setupOverview($,el,api,selected,roles,fmt){
 const seconds=ms=>ms==null?'—':fmt(+(ms/1000).toFixed(1))+' 秒';
 const percent=(a,b)=>a==null||!b?'—':(100*a/b).toFixed(1)+'%';
 let generation=0;
 $('overview').onclick=async()=>{
  const task=selected(),version=++generation;
  if(!task)return;
  const area=$('groupBody');
  $('groupTitle').textContent=task.parentTitle||task.title;
  area.textContent='正在汇总各轮数据…';
  $('groupInfo').showModal();
  try{
   const stats=await api('/'+task.id+'/summary');
   if(!$('groupInfo').open||generation!==version)return;
   const tiles=el('div','groupTiles');
   for(const [key,value] of [['任务',stats.tasks],['已验收',stats.accepted],['运行中',stats.running],['要求返工',stats.revisions]]){
     const card=el('div');
     card.append(el('span','',key),el('strong','',fmt(value)));
     tiles.append(card);
   }
   const pairs=[
    ['首轮通过率',percent(stats.firstAccepted,stats.firstReviewed)+' · '+stats.firstAccepted+' / '+stats.firstReviewed],
    ['已报 Token',fmt(stats.tokens)+' · '+stats.tokenRounds+' / '+stats.rounds+' 轮'],
    ['输入（含缓存） / 输出',fmt(stats.input)+' / '+fmt(stats.output)],
    ['缓存命中率',percent(stats.cacheRead,stats.cacheInput)],
    ['额外审查 Token',fmt(stats.reviewTokens)],
    ['起止跨度 / 并行重叠',seconds(stats.elapsedMs)+' / '+seconds(stats.overlapMs)],
    ['已结束的人工审批等待',seconds(stats.approvalWaitMs)]
   ];
   if(stats.failureAccepted)pairs.unshift(['其中失败后复核通过',fmt(stats.failureAccepted)+' 项 · 不计入首轮通过率']);
   const dl=el('dl');
   dl.append(...pairs.flatMap(([key,v])=>[el('dt','',key),el('dd','',v)]));
   const split=el('div','roleUsage');
   for(const [role,s] of Object.entries(stats.byRole)){
     const row=el('div');
     const bar=el('progress');bar.max=stats.tokens||1;bar.value=s.tokens||0;
     bar.setAttribute('aria-label',roles[role]+' Token 占比');
     row.append(el('span','',roles[role]+' · '+s.rounds+' 轮'),bar,el('b','',fmt(s.tokens)));
     split.append(row);
   }
   area.replaceChildren(tiles,dl,split,el('p','', (task.parentId?'包含同一会话的全部工作区和归档任务。':'未分组，仅统计本任务。')+
     '缺失数据标为 —，并行重叠按累计时长减去活动区间并集估算。'+(stats.missing?'缺失 '+stats.missing+' 轮。':'')));
  }catch{if(generation===version)area.textContent='统计暂不可用，请确认面板服务已更新。';}
 };
}

export function reviewNotes(el,cards,j,d,time){
 const notes={warnTokens:'Token 用量提醒',warnTools:'工具次数提醒',maxElapsed:'耗时提醒',repeat:'连续重复调用',
    invalid_report:'报告字段不完整',incomplete:'仍有阻塞',skipped:'有跳过项',missing_sources:'调查依据不足',truncated:'报告已截断',
    invalid_findings:'审查依据不完整',files_mismatch:'报告文件与 Git 记录不一致',unstructured:'自由文本报告',missing_checks:'缺少验证命令',
    invalid_check:'缺少有效退出码',nonzero_check:'有非零退出码',missing_required_check:'指定验证未报告通过'};
 const flags=[...(j.warnings||[]),...(j.flags||[])].map(x=>Object.hasOwn(notes,x)?notes[x]:null).filter(Boolean);
 const failed=j.status==='failed';
 const resolved=failed&&j.review==='accept';
 if(failed){
   const cause=j.errorCode==='OUT_OF_SCOPE'?'发现任务范围外的文件变动（OUT_OF_SCOPE）':j.errorCode||'请查看本机任务结果';
   const info=el('div','missing');
   info.append(el('strong','',resolved?'原始执行失败':'执行失败'),el('div','',cause));
   if(!resolved&&!j.archived&&!j.historical){
     info.append(el('div','','可请主代理复核 '+j.id+' 第 '+j.attempt+' 轮，核实变更与测试后登记结论。'));
   }
   cards.push(info);
 }
 if(flags.length)cards.push(el('p','missing',(resolved?'原报告提示 · ':'请核对 · ')+flags.join('、')));
 for(const entry of d.reviews||[]){
   const row=el('div','decision '+(entry.verdict==='accept'?'done':''));
   row.append(el('strong','',entry.verdict==='accept'?(failed?'已复核通过':'验收通过'):'要求返工'),el('time','',time(entry.at)));
   if(entry.reason||entry.evidence)row.append(el('p','reviewNote',[entry.reason&&'原因：'+entry.reason,entry.evidence&&'证据：'+entry.evidence].filter(Boolean).join('\n')));
   cards.push(row);
 }
}
