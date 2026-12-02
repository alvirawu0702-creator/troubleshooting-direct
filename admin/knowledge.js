import {dateText,esc,icon,renderKnowledgeEditor,renderKnowledgeRevision} from './knowledge-editor.js';

const detailPath=id=>'/knowledge/'+encodeURIComponent(id);
const detailHref=id=>'#knowledge/'+encodeURIComponent(id);
const pageSize=10;
const option=(value,label,chosen)=>'<option value="'+esc(value)+'"'+(value===chosen?' selected':'')+'>'+esc(label)+'</option>';
const blank='<p class="kb-status">暂无匹配的知识。</p>';

function modal(title,body,footer,drawer=false) {
  const dialog=document.createElement('dialog');
  dialog.className=drawer?'kb-modal kb-drawer':'kb-modal';dialog.setAttribute('aria-label',title);
  dialog.innerHTML='<header><h2>'+esc(title)+'</h2><button type="button" class="kb-inline" data-close aria-label="关闭">关闭</button></header>'+
    body+'<p class="kb-error" data-error role="alert"></p><footer><button type="button" class="kb-btn" data-close>取消</button>'+footer+'</footer>';
  dialog.querySelectorAll('[data-close]').forEach(b=>b.onclick=()=>dialog.close());
  dialog.addEventListener('close',()=>dialog.remove(),{once:true});document.body.append(dialog);dialog.showModal();
  return dialog;
}

function tableRows(rows,canManage) {
  if(!rows.length)return '<div class="kb-pad">'+blank+'</div>';
  const row=a=>{
    const n=a.flowIds.length,href=esc(detailHref(a.id)),off=a.status==='disabled';
    return `<tr><td><div class="kb-rowfile"><span class="kb-fileicon">${icon('file')}</span><div><a class="kb-rowtitle" title="${esc(a.title)}" href="${href}">${esc(a.title)}</a>
      <div class="kb-rowmeta"><span title="${esc(a.id)}">${esc(a.id.substring(0,8))}</span> · ${esc(a.source)} ${off?'<span class="kb-tag off">已禁用</span>':''}</div></div></div></td>
      <td>${esc(a.category||'待分类')}</td><td><span class="kb-tag ${n?'on':'off'}">${n>1?'已关联 '+n+' 条':n?'已生成':'未生成'}</span></td>
      <td>${esc(dateText(a.updated))}</td><td><div class="kb-actions">${canManage?'<button type="button" class="kb-inline kb-delete" data-delete="'+esc(a.id)+'">删除</button><button class="kb-inline" data-visibility="'+esc(a.id)+'">'+(off?'启用':'禁用')+'</button>':''}<a class="kb-inline" href="${href}">编辑</a></div></td></tr>`;
  };
  return '<table class="kb-table"><thead><tr><th>知识标题</th><th>所属分类</th><th>排障流</th><th>最近更新</th><th>操作</th></tr></thead><tbody>'+rows.map(row).join('')+'</tbody></table>';
}

export function createKnowledgeModule({root,api,session,rememberGeneration,onRename}) {
  const filters={q:'',category:'',status:'',page:1};
  let editor,timer,sequence=0,listVersion=0,lastList,dialog,pendingGenerate;
  const currentSession=()=>typeof session==='function'?session():session;
  const setHash=hash=>{location.hash=hash;};
  const report=(el,err)=>{if(el?.isConnected)el.textContent=err.message;};
  const showError=err=>{root.innerHTML='<p class="kb-error" role="alert"></p><button class="kb-btn" data-retry>重试</button>';root.querySelector('p').textContent=err.message;};
  function closeDialog(){if(dialog?.open)dialog.close();dialog=undefined;}
  function dispose(){sequence++;listVersion++;clearTimeout(timer);editor?.dispose();editor=undefined;closeDialog();}
  function canLeave(){return !editor||editor.canLeave();}
  function getList(params){return api('/knowledge?'+new URLSearchParams(params));}
  async function openFlow(a) {
    if(a.flowIds.length!==1){setHash('#flows/'+encodeURIComponent(a.id));return;}
    const res=await api('/flows?knowledgeId='+encodeURIComponent(a.id)+'&pageSize=2');
    if(!res.items.length)throw new Error('未找到关联排障流，请刷新知识后重试。');
    if(res.total>1){setHash('#flows/'+encodeURIComponent(a.id));return;}
    setHash('#draft/'+encodeURIComponent(res.items[0].draftId));
  }
  function methodHTML(){
    const session=currentSession();
    const ai=session.canManage && session.ai?.available;
    const method=(value,name,hint,checked)=>'<label><input type="radio" name="kb-method" value="'+value+'" '+(checked?'checked':'')+'><span>'+name+'<small>'+hint+'</small></span></label>';
    return '<fieldset class="kb-methods"><legend>生成方式</legend>'+
      (ai?method('ai','智谱 GLM · 使用全文','从原文中提取步骤、分支及对应依据。',true):'')+
      method('local','本地规则','按知识原文的结构提取步骤与跳转。',!ai)+'</fieldset>';
  }
  async function submitGeneration(a,method,flowId,requestKey) {
    const task=await api('/generations','POST',{knowledgeId:a.id,knowledgeRevision:a.revision,method,requestKey,
      ...(method==='ai'&&{configId:currentSession().ai.configId}),...(flowId&&{flowId})});
    closeDialog();
    if(task.draftId){setHash('#draft/'+encodeURIComponent(task.draftId));return;}
    rememberGeneration?.({...task,knowledgeId:a.id,flowId:task.flowId||flowId||null});
    setHash('#generation/'+encodeURIComponent(task.requestKey));
  }
  function generate(a,flowId) {
    closeDialog();
    if(a.status!=='enabled')throw new Error('这篇知识已禁用，恢复启用后才能生成。');
    if(!flowId&&a.flowIds.length)return openFlow(a);
    const details='<div class="kb-source-heading"><strong>来源知识</strong>'+
      (flowId?'':'<button type="button" class="kb-inline" data-reselect>重新选择</button>')+'</div>'+
      '<div class="kb-source-card"><strong>'+esc(a.title)+'</strong><small>知识修订 V'+Number(a.revision)+' · '+esc(a.category||'待分类')+'</small></div>';
    const d=dialog=modal('从知识创建排障流','<div class="kb-choice">'+details+methodHTML()+
      '<p class="kb-note">生成后打开'+(flowId?'同一流程的新草稿':'首份流程草稿')+'，可继续编辑步骤和分支。</p></div>',
      '<button class="kb-btn primary-action" data-submit>开始生成</button>',true);
    const reselect=d.querySelector('[data-reselect]');
    if(reselect)reselect.onclick=()=>choose({});
    let key=crypto.randomUUID(),lastMethod;
    d.querySelector('[data-submit]').onclick=async()=>{
      const method=d.querySelector('[name=kb-method]:checked').value;
      if(lastMethod&&lastMethod!==method)key=crypto.randomUUID();lastMethod=method;
      d.inert=true;
      try{await submitGeneration(a,method,flowId,key);}catch(e){report(d.querySelector('[data-error]'),e);}finally{d.inert=false;}
    };
  }
  async function choose({flowId,knowledgeId}={}) {
    closeDialog();
    if(flowId&&knowledgeId){generate(await api(detailPath(knowledgeId)),flowId);return;}
    const d=dialog=modal('选择来源知识','<div class="kb-choice"><input type="search" aria-label="搜索启用的知识" placeholder="搜索知识标题或 ID"><span class="kb-legend">已启用的知识</span><div class="kb-choices" aria-label="启用的知识"></div><div class="kb-foot"><span data-count></span><div class="kb-actions"><button type="button" class="kb-btn" data-prev>上一页</button><button type="button" class="kb-btn" data-next>下一页</button></div></div></div>','<button class="kb-btn primary-action" data-submit disabled>下一步</button>',true);
    const search=d.querySelector('input[type=search]'),rows=d.querySelector('.kb-choices'),submit=d.querySelector('[data-submit]'),error=d.querySelector('[data-error]');
    let page=1,picked=null,version=0,wait,records=[];
    async function load(){
      const serial=++version;picked=null;submit.disabled=true;
      rows.textContent='正在读取知识…';error.textContent='';
      try{
        const data=await getList({q:search.value.trim(),status:'enabled',page,pageSize:12});
        if(!d.open||serial!==version)return;records=data.items;page=data.page;
        rows.innerHTML=records.length?records.map(a=>'<label><input type="radio" name="knowledge-choice" value="'+esc(a.id)+'"><span>'+esc(a.title)+'<small class="kb-rowmeta">'+esc(a.category||'待分类')+' · V'+Number(a.revision)+(a.flowIds.length?' · 已有关联流程':'')+'</small></span></label>').join(''):blank;
        d.querySelector('[data-prev]').disabled=page===1;d.querySelector('[data-next]').disabled=page*12>=data.total;
        d.querySelector('[data-count]').textContent='第 '+page+' 页，共 '+data.total+' 条';
      }catch(e){if(serial===version)report(error,e);}
    }
    search.oninput=()=>{clearTimeout(wait);page=1;version++;picked=null;submit.disabled=true;wait=setTimeout(load,180);};
    d.addEventListener('close',()=>clearTimeout(wait),{once:true});
    d.querySelector('[data-prev]').onclick=()=>{page--;load();};d.querySelector('[data-next]').onclick=()=>{page++;load();};
    rows.onchange=e=>{picked=records.find(a=>a.id===e.target.value);submit.disabled=!picked;submit.textContent=picked?.flowIds.length&&!flowId?'查看排障流':'下一步';};
    submit.onclick=async()=>{if(!picked)return;submit.disabled=true;try{const a=await api(detailPath(picked.id));if(!d.open)return;if(a.status!=='enabled')throw new Error('这篇知识已禁用，请重新选择。');if(!flowId&&a.flowIds.length){await openFlow(a);d.close();}else generate(a,flowId);}catch(e){report(error,e);}finally{submit.disabled=false;}};
    await load();
  }
  async function refreshList(scope) {
    const serial=++listVersion;
    const result=await getList({...filters,pageSize});
    if(scope!==sequence||serial!==listVersion)return;
    filters.page=result.page;
    lastList=result;
    const items=[...result.categories];if(result.uncategorizedCount||filters.category==='uncategorized')items.push({name:'uncategorized',count:result.uncategorizedCount});
    const name=v=>v==='uncategorized'?'待分类':v||'全部知识';
    const filterRows=[{name:'',count:result.totalCount},...items];
    const q=s=>root.querySelector(s);
    q('.kb-side').innerHTML='<h2>知识目录</h2>'+filterRows.map((c,i)=>(i===1?'<hr class="kb-divider">':'')+'<button data-cat="'+esc(c.name)+'" aria-pressed="'+(filters.category===c.name)+'">'+icon(i?'file':'knowledge')+'<span>'+esc(name(c.name))+'</span><span>'+c.count+'</span></button>').join('');
    q('.kb-mobile-category').innerHTML=filterRows.map(c=>option(c.name,name(c.name),filters.category)).join('');
    q('[data-list-title]').textContent=name(filters.category);q('[data-count]').textContent=result.total;
    q('[data-rows]').innerHTML=tableRows(result.items,currentSession().canManage);
    q('[data-pages]').textContent='第 '+filters.page+' / '+Math.max(1,Math.ceil(result.total/result.pageSize))+' 页，共 '+result.total+' 条';
    q('[data-prev]').disabled=filters.page<=1;q('[data-next]').disabled=filters.page*result.pageSize>=result.total;
    q('[data-error]').textContent='';
  }
  function visibility(a,refresh) {
    const enable=a.status==='disabled',verb=enable?'启用':'禁用';
    const d=dialog=modal(verb+'知识','<p>「'+esc(a.title)+'」'+(enable?'将重新出现在生成候选列表中。':'将停止用于生成新草稿。现有 '+a.flowIds.length+' 条关联流程及其发布状态会保留。')+'</p>','<button class="kb-btn primary-action" data-submit>确认'+verb+'</button>');
    const btn=d.querySelector('[data-submit]');btn.onclick=async()=>{btn.disabled=true;try{await api(detailPath(a.id)+'/visibility','PATCH',{enabled:enable});d.close();await refresh();}catch(e){report(d.querySelector('[data-error]'),e);}finally{btn.disabled=false;}};
  }
  async function confirmDeletion(article,refresh) {
    closeDialog();
    const path=detailPath(article.id);
    const d=dialog=modal('删除知识','<div data-impact aria-live="polite"></div>','<button type="button" class="kb-btn primary-action" data-submit disabled>确认删除</button>');
    const impact=d.querySelector('[data-impact]'),error=d.querySelector('[data-error]'),submit=d.querySelector('[data-submit]');
    const cancelButtons=d.querySelectorAll('[data-close]');
    let token,pending=false,confirmedTitle=article.title;
    d.addEventListener('cancel',event=>{if(pending)event.preventDefault();});
    async function loadImpact() {
      token=null;submit.disabled=true;impact.textContent='正在核对关联排障流…';
      try {
        const result=await api(path+'/delete-impact');
        if(!d.open)return;
        confirmedTitle=result.title;
        const rows=result.flows,published=rows.filter(flow=>flow.published).length;
        const summary=rows.length?'以下 '+rows.length+' 条关联排障流将一并删除，包括草稿、审核记录和所有发布版本。':'这篇知识没有关联排障流。';
        impact.innerHTML='<p>确认删除「'+esc(confirmedTitle)+'」？'+esc(summary)+'</p>'+
          (rows.length?'<ul class="kb-delete-flows">'+rows.map(flow=>'<li>'+esc(flow.title||'未命名排障流')+(flow.published?' <span class="kb-tag on">已发布</span>':'')+(flow.shared?' <span class="kb-tag">也关联了其他知识</span>':'')+'</li>').join('')+'</ul>':'')+
          (published?'<p>其中 '+published+' 条已发布，网站同步后将下架。</p>':'')+
          '<p class="kb-note">删除后无法在工作台恢复。</p>';
        token=result.token;submit.disabled=!token;
      }catch(e){if(d.open){impact.replaceChildren();report(error,e);}}
    }
    submit.onclick=async()=>{
      if(!token||pending)return;
      pending=true;submit.disabled=true;cancelButtons.forEach(b=>b.disabled=true);error.textContent='';
      try {
        await api(path,'DELETE',{token});
        if(!d.open)return;
        d.close();await refresh();
        const notice=root.querySelector('[data-notice]');
        if(notice)notice.textContent='已删除「'+confirmedTitle+'」。';
      }catch(e){
        report(error,e);
        if(e.status===409&&d.open)await loadImpact();
      }finally{pending=false;cancelButtons.forEach(b=>b.disabled=false);submit.disabled=!token;}
    };
    await loadImpact();
  }
  function library(scope) {
    root.innerHTML=`<p data-error class="kb-error" role="alert"></p><p data-notice class="kb-status" role="status"></p><div class="kb-side-layout"><aside class="kb-panel kb-side" aria-label="知识目录"></aside><section class="kb-panel kb-list" aria-labelledby="kb-list-title">
      <header class="kb-tools"><h1 id="kb-list-title"><span data-list-title>全部知识</span> <span class="kb-number" data-count></span></h1><div class="kb-filters">
      <input type="search" aria-label="搜索知识标题或 ID" placeholder="搜索知识标题或 ID" maxlength="200">
      <select class="kb-mobile-category" aria-label="按分类筛选"></select><select data-status aria-label="按状态筛选">${option('','全部状态',filters.status)}${option('enabled','已启用',filters.status)}${option('disabled','已禁用',filters.status)}</select>
      <a href="#knowledge/new" class="kb-btn primary-action">${icon('plus')}新建知识</a></div></header>
      <div data-rows>正在读取知识…</div><footer class="kb-foot"><span data-pages></span><div class="kb-actions"><button class="kb-btn" data-prev>上一页</button><button class="kb-btn" data-next>下一页</button></div></footer></section></div>`;
    const search=root.querySelector('input[type=search]');search.value=filters.q;
    const refresh=()=>refreshList(scope).catch(e=>{if(scope===sequence)report(root.querySelector('[data-error]'),e);});
    function changeCategory(value){filters.category=value;filters.page=1;refresh();}
    root.querySelector('.kb-mobile-category').onchange=e=>changeCategory(e.target.value);
    root.querySelector('.kb-side').onclick=e=>{const b=e.target.closest('[data-cat]');if(b)changeCategory(b.dataset.cat);};
    root.querySelector('[data-status]').onchange=e=>{filters.status=e.target.value;filters.page=1;refresh();};
    search.oninput=()=>{clearTimeout(timer);listVersion++;filters.q=search.value.trim();filters.page=1;timer=setTimeout(refresh,180);};
    root.querySelector('[data-prev]').onclick=()=>{filters.page=Math.max(1,filters.page-1);refresh();};root.querySelector('[data-next]').onclick=()=>{filters.page++;refresh();};
    root.querySelector('[data-rows]').onclick=e=>{
      const button=e.target.closest('[data-visibility],[data-delete]');
      if(!button)return;
      const article=lastList?.items.find(a=>a.id===(button.dataset.delete||button.dataset.visibility));
      if(!article)return;
      root.querySelector('[data-notice]').textContent='';
      if(button.hasAttribute('data-delete'))confirmDeletion(article,refresh);
      else visibility(article,refresh);
    };
    return refresh();
  }
  async function show(mode,id,revision) {
    dispose();const scope=sequence;
    if(mode==='list')return library(scope);
    root.innerHTML='<p class="kb-status" role="status">正在读取知识…</p>';
    try{
      if(mode==='revision'){
        const snapshot=await api(detailPath(id)+'/revisions/'+encodeURIComponent(revision));
        if(scope===sequence)renderKnowledgeRevision(root,id,snapshot);
        return;
      }
      const [article,catalog]=await Promise.all([mode==='detail'?api(detailPath(id)):null,lastList||getList({page:1,pageSize:1})]);
      if(scope!==sequence)return;
      editor=renderKnowledgeEditor(root,article,{api,categories:catalog.categories,openFlow,generate,
        saved:async(a,andGenerate)=>{
          if(article && a.title!==article.title)onRename?.(a.id);
          if(scope!==sequence)return;
          editor?.dispose();editor=undefined;
          const dest=detailHref(a.id);
          if(andGenerate)pendingGenerate=a.id;
          if(location.hash===dest)await show('detail',a.id);else setHash(dest);
        }});
      if(pendingGenerate&&pendingGenerate===article?.id){pendingGenerate=null;await generate(article);}
    }catch(e){
      if(scope!==sequence)return;
      showError(e);root.querySelector('[data-retry]').onclick=()=>show(mode,id,revision);
    }
  }
  return {show,choose,dispose,canLeave,isDirty:()=>!!editor?.isDirty()};
}
