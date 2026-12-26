const labels={
  ready:'干净工作树',integrated:'已集成',removed:'已回收',legacy:'旧任务，需人工核对',
  changes:'改动未完整核实',busy:'正在使用或已锁定',identity_changed:'仓库或 HEAD 已变化',
  special_index:'特殊索引或文件类型',ineligible:'不符合验收条件',missing:'目录不存在',
  recovery:'有待恢复的原文件',check_failed:'检查失败'
};
const groups={all:'全部在册',safe:'可回收',keep:'需保留',removed:'已回收'};
const group=r=>r.state==='removed'?'removed':r.key?'safe':'keep';
function size(bytes){
  if(bytes==null)return '未知';
  const i=Math.min(4,Math.floor(Math.log2(Math.max(1,bytes))/10));
  return +(bytes/1024**i).toFixed(2)+' '+['B','KiB','MiB','GiB','TiB'][i];
}
const total=rows=>size(rows.reduce((n,r)=>n+(r.bytes??0),0))+(rows.some(r=>r.bytes==null)?' + 未知':'');
const headers={'X-Dispatcher':'local'};

export function setupTrees($,el,refresh){
  const dialog=$('treeInfo'),summary=$('treeSummary'),list=$('treeList'),search=$('treeSearch');
  const note=$('treeNote'),apply=$('reclaimTrees'),all=$('selectTrees'),scan=$('scanTrees');
  let rows=[],filter='all',busy=false,applying=false;
  const selected=new Set();
  function render(){
    const query=search.value.trim().toLowerCase();
    const matches=rows.filter(r=>[r.project,r.title,r.id].join(' ').toLowerCase().includes(query));
    const visible=scope=>matches.filter(r=>scope==='all'?group(r)!=='removed':group(r)===scope);
    summary.replaceChildren();
    for(const [key,label] of Object.entries(groups)){
      const subset=visible(key),button=el('button','',label+' · '+subset.length);
      button.append(el('strong','',total(subset)));
      button.setAttribute('aria-pressed',String(filter===key));
      button.disabled=busy;
      button.onclick=()=>{filter=key;selected.clear();render();};
      summary.append(button);
    }
    const filtered=visible(filter),eligible=filtered.filter(r=>r.key);
    dialog.classList.toggle('hasFolders',filtered.some(r=>r.canOpen));
    function selection(){
      all.disabled=busy||!eligible.length;
      all.checked=eligible.length>0&&selected.size===eligible.length;
      all.indeterminate=selected.size>0&&!all.checked;
      apply.disabled=busy||!selected.size;
      apply.textContent=selected.size?'回收 '+selected.size+' 棵 · '+total([...selected]):'回收所选';
    }
    all.onchange=()=>{
      selected.clear();
      if(all.checked)for(const r of eligible)selected.add(r);
      render();
    };
    selection();
    list.replaceChildren();
    if(!filtered.length)list.append(el('p','',busy?'正在核对工作树…':'没有符合条件的工作树'));
    for(const r of filtered){
      const row=el('div','treeRow'),box=el('input'),task=el('div','treeTask');
      box.type='checkbox';box.checked=selected.has(r);box.disabled=busy||!r.key;
      box.setAttribute('aria-label','选择 '+r.id);
      box.onchange=()=>{if(box.checked)selected.add(r);else selected.delete(r);selection();};
      const link=el('a','',r.title);
      link.href='#'+r.id+'/dialogue';
      link.onclick=e=>{if(applying)e.preventDefault();else dialog.close();};
      task.append(link,el('small','',r.project?r.project+' / '+r.id:r.id));
      const state=el('div','treeStatus '+group(r),labels[r.state]||labels.check_failed);
      if(r.commit){
        const ref=el('code','',r.commit.slice(0,10));
        ref.title=r.commit;state.append(ref);
      }
      const bytes=el('span','',size(r.bytes));
      if(r.bytes!=null)bytes.title=r.bytes.toLocaleString()+' 字节';
      row.append(box,task,state,bytes);
      if(r.canOpen){
        const open=el('button','openTree','打开目录');
        open.title='在文件资源管理器中打开 '+r.id;
        open.setAttribute('aria-label',open.title);
        open.disabled=busy;
        open.onclick=async()=>{
          if(busy)return;
          open.disabled=true;
          try{
            const res=await fetch('/api/worktrees/'+r.id+'/open',{method:'POST',headers});
            if(!open.isConnected||busy)return;
            if(res.status===404){
              note.textContent='工作树已移除或路径有变，请重新检查。';
              return;
            }
            if(!res.ok)throw Error();
            note.textContent='已请求资源管理器打开 '+r.id+'。查看目录不会暂停自动回收。';
          }catch{
            if(open.isConnected&&!busy)note.textContent='无法打开目录，请检查本机面板和资源管理器。';
          }finally{open.disabled=busy;}
        };
        row.append(open);
      }
      list.append(row);
    }
  }
  function setBusy(value){
    busy=value;scan.disabled=search.disabled=value;render();
  }
  async function load(message=''){
    selected.clear();rows=[];setBusy(true);
    note.textContent=message+'正在检查本机全部项目（含归档）…';
    try{
      const response=await fetch('/api/worktrees',{headers});
      if(!response.ok)throw Error();
      rows=await response.json();
      rows.sort((a,b)=>Number(!!b.key)-Number(!!a.key)||(b.bytes??0)-(a.bytes??0));
      note.textContent=message||'含归档任务。按文件长度估算，回收只移除工作树，保留任务记录。';
    }catch{note.textContent=message+'检查失败，请重新检查或重启面板。';}
    finally{setBusy(false);}
  }
  apply.onclick=async()=>{
    if(!selected.size||busy)return;
    const ids=[...selected].slice(0,6).map(r=>r.id).join('、')+(selected.size>6?' 等':'');
    if(!window.confirm('确认回收所选 '+selected.size+' 棵工作树（'+total([...selected])+'）？\n'+ids+
      '\n将直接删除本地工作树目录，不经过回收站。请先停止编辑。系统会逐项复验，跳过有变化的任务并保留任务记录。'))return;
    applying=$('closeTrees').disabled=true;setBusy(true);
    let done=0,skipped=0,unknown=0;
    for(const r of selected){
      note.textContent='正在复验并回收 '+r.id+'…';
      try{
        const res=await fetch('/api/worktrees/'+r.id+'/reclaim',{method:'POST',headers:{...headers,'X-Tree-Preview':r.key}});
        if(res.status===409)skipped++;
        else if(res.ok&&(await res.json()).state==='removed')done++;
        else unknown++;
      }catch{unknown++;}
    }
    applying=$('closeTrees').disabled=false;
    await load('已回收 '+done+' 棵，跳过 '+skipped+' 棵，结果待核对 '+unknown+' 棵。');
    refresh();
  };
  dialog.oncancel=e=>{if(applying)e.preventDefault();};
  scan.onclick=()=>load();
  search.oninput=()=>{selected.clear();render();};
  $('trees').onclick=()=>{
    dialog.showModal();
    if(!busy){filter='all';search.value='';load();}
  };
  if(new URLSearchParams(location.search).get('view')==='worktrees')$('trees').click();
}
