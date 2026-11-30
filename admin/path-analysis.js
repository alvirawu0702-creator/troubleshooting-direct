import {renderOverview,disposeOverview} from './path-overview.js';

export function mountPathAnalysis(host, template, api) {
 const root=host.shadowRoot || host.attachShadow({mode:'open'});
 root.replaceChildren(template.content.cloneNode(true));
 const $=id=>root.getElementById(id);
const paths={book:'M4 4h6a3 3 0 0 1 2 1 3 3 0 0 1 2-1h6v15h-6a3 3 0 0 0-2 1 3 3 0 0 0-2-1H4z M12 5v15',flow:'M3 4h7v5H3z M14 15h7v5h-7z M6 9v6a3 3 0 0 0 3 3h5',chart:'M3 3v17h18 M7 15v-3m5 3V7m5 8v-5',settings:'M3 7h7m4 0h7M3 17h12m4 0h2 M14 7a2 2 0 1 1-4 0 2 2 0 1 1 4 0 M19 17a2 2 0 1 1-4 0 2 2 0 1 1 4 0',file:'M5 3h9l5 5v13H5z M14 3v5h5 M8 12h8m-8 4h6',info:'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0 M12 11v6 M12 7v.1',calendar:'M4 5h16v16H4z M8 2v6m8-6v6 M4 11h16',down:'m6 9 6 6 6-6',right:'m9 6 6 6-6 6',branch:'M5 5v14 M5 12h6c4 0 3-6 7-6h2 M5 12h6c4 0 3 6 7 6h2 M17 3l3 3-3 3m0 6 3 3-3 3',list:'M4 6h2m3 0h11M4 12h2m3 0h11M4 18h2m3 0h11',back:'m10 6-6 6 6 6 M4 12h17',pointer:'m4 3 6 17 3-7 7-3z',lock:'M5 10h14v11H5z M8 10V7a4 4 0 0 1 8 0v3',x:'m6 6 12 12M18 6 6 18',open:'M3 6h18v14H3z M3 10h18',start:'m8 4 12 8-12 8z',click:'M9 12V6a2 2 0 0 1 4 0v5l2-1 4 2v5l-3 4h-6l-6-7 2-2z',check:'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0 M8 12l3 3 5-6'};
function icon(key,cls=''){return '<svg class="ic '+cls+'" viewBox="0 0 24 24" aria-hidden="true"><path d="'+paths[key]+'"/></svg>'}
root.querySelectorAll('[data-i]').forEach(el=>el.outerHTML=icon(el.dataset.i));
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const fmt=n=>new Intl.NumberFormat('en-US').format(n||0);
const pct=(n,d)=>d?((n/d)*100).toFixed(1).replace(/\.0$/,'')+'%':'—';

 const opt=(id,label)=>'<option value="'+esc(id)+'">'+esc(label)+'</option>';
 const gray='var(--flow-external)';
 const externalTypes=new Set(['ticket','store','purchase','external']);
 const externalLabels={ticket:'提交服务工单',store:'查询服务中心',purchase:'购买配件',external:'外部页面'};
 const lifetime=new AbortController();
 let catalog=[],article=null,version=null,stats=null,current=null,displaySteps=[];
 let mode='overview',lastPathMode='overview',group='choice',path=[],tableOrigin=null;
 let reportRequest=null,pathRequest=null,pathData=null,pathKey='';
 let retryOperation=null,loadingReport=false;
 let dialogState=null,dialogOrigin=null,control=null,restoreDepth=0;

 function external(a){return externalTypes.has(a.targetKind)}
 function observable(a){return !external(a) && Boolean(a.target)}
 function branchTone(a){
   if(external(a))return gray;
   const to=lookup(a.target),kind=to?.kind || a.targetKind;
   if(to?.analyticsOutcome==='unsuccessful'||kind==='stop')return 'var(--flow-stop)';
   if(['complete','resolved'].includes(kind))return 'var(--flow-complete)';
   return 'var(--flow-step)';
 }
 function lookup(id){return displaySteps.find(s=>s.id===id)}
 function entryStep(){return article?.steps.find(s=>s.id===article.entry && s.actions.length)||article?.steps.find(s=>s.actions.length)}
 function targetName(a){return lookup(a.target)?.title || externalLabels[a.targetKind] || '后续步骤'}
 function stepStats(s){
   const source=mode==='graph' && path.length && current?.id===s.id?pathData:stats;
   return source?.steps?.[s.id] || {reached:0,miss:0,actions:{}};
 }
 function numbers(s,a){return stepStats(s).actions?.[a.id] || {first:0,clicks:0,attempts:0,arrived:null}}
 function addExternalNodes(steps){
   const nodes=new Map(steps.map(s=>[s.id,{...s,actions:[]}]));
   for(const s of steps){
     nodes.get(s.id).actions=s.actions.map(a=>{
       if(!external(a)||a.target)return a;
       let target=JSON.stringify([s.id,a.id]);
       while(nodes.has(target))target+=':';
       nodes.set(target,{id:target,title:a.label||externalLabels[a.targetKind],kind:a.targetKind,actions:[]});
       return {...a,target};
     });
   }
   return Array.from(nodes.values());
 }
 function notice(message,retry=null){
   $('load-message').textContent=message;
   $('load-state').hidden=!message;
   $('retry').hidden=!retry;
   retryOperation=retry;
 }
 function clearResults(){
   disposeOverview($('overview-pane'));
   $('overview-pane').replaceChildren();
   $('metrics').hidden=true;$('results').hidden=true;
   $('dates').textContent='';
   if($('dialog').open)$('dialog').close();
   dialogState=null;
 }
 function selectedArticle(){return catalog.find(item=>item.id===$('article').value)}
 function selectVersions(preferred){
   const versions=selectedArticle()?.versions||[];
   $('ver').innerHTML=versions.map(v=>opt(v.id,v.label)).join('');
   $('ver').value=versions.find(v=>v.id===preferred)?.id || versions.find(v=>v.active)?.id || versions[0]?.id || '';
 }
 function queryScope(){
   return new URLSearchParams({flowId:$('article').value,releaseId:$('ver').value,days:$('days').value});
 }
 async function loadCatalog(snapshot=null){
   const signal=lifetime.signal;
   clearResults();notice('正在读取已发布文章…');
   $('view-filters').inert=true;
   try{
     const result=await api('/path-analysis/catalog','GET',undefined,signal);
     if(signal.aborted)return;
     catalog=result.articles.filter(item=>item.versions.length);
     $('article').innerHTML=catalog.map(item=>opt(item.id,item.title)).join('');
     if(!catalog.length){
       $('filter-summary').hidden=true;$('filter-name').textContent='暂无已发布文章';
       notice('暂无可分析的已发布文章。排障流发布后，可在这里查看点击数据。',()=>loadCatalog());
       return;
     }
     $('filter-summary').hidden=false;
     if(snapshot && catalog.some(a=>a.id===snapshot.article))$('article').value=snapshot.article;
     if(['7','30','90'].includes(snapshot?.days))$('days').value=snapshot.days;
     selectVersions(snapshot?.version);
     await loadReport(snapshot);
   }catch(error){
     if(!signal.aborted)notice('文章清单读取失败。'+error.message,()=>loadCatalog(snapshot));
   }finally{if(!signal.aborted)$('view-filters').inert=false}
 }
 async function loadReport(snapshot=null){
   reportRequest?.abort();pathRequest?.abort();
   const request=new AbortController(),signal=request.signal;
   reportRequest=request;loadingReport=true;pathKey='';pathData=null;
   clearResults();notice('正在读取这个版本的排障数据…');
   const params=queryScope(),selected=selectedArticle();
   $('filter-name').textContent=selected.title;
   $('filter-scope').textContent=[$('ver').selectedOptions[0]?.text,$('days').selectedOptions[0]?.text].filter(Boolean).join(' · ');
   try{
     const result=await api('/path-analysis/report?'+params,'GET',undefined,signal);
     if(signal.aborted||lifetime.signal.aborted)return;
     article=result.article;version=params.get('releaseId');stats=result.stats;
     displaySteps=addExternalNodes(article.steps);
     const choices=article.steps.filter(s=>s.actions.length);
     current=entryStep();mode='overview';lastPathMode='overview';group='choice';path=[];tableOrigin=null;
     $('step').innerHTML=choices.map(s=>opt(s.id,s.title)).join('');
     $('table-step').innerHTML=opt('all','全部步骤')+article.steps.map(s=>opt(s.id,s.title)).join('');
     $('context').textContent=[(article.series||[]).join('、'),article.language,$('ver').selectedOptions[0]?.text].filter(Boolean).join('  /  ');
     $('dates').textContent=result.from+' — '+result.to+' · 上海时间';
     $('metrics').hidden=false;$('results').hidden=false;notice('');
     loadingReport=false;
     if(snapshot && snapshot.article===article.id && snapshot.version===version)applyState(snapshot);
     else update();
     replaceEntry();
   }catch(error){
     if(!signal.aborted && !lifetime.signal.aborted){
       loadingReport=false;
       notice('分析数据读取失败。'+error.message,()=>loadReport(snapshot));
     }
   }
 }
 function renderSingle(){
   const key=JSON.stringify(path);
   if(!path.length || (key===pathKey && pathData)){
     $('viz').removeAttribute('aria-busy');
     drawGraph();return;
   }
   $('trail').hidden=false;
   $('trail').textContent='当前路径　'+[...path.map(edge=>edge.stepId),current.id].map(id=>lookup(id)?.title).join('　›　');
   $('step').value=current.id;
   if(key===pathKey && pathRequest)return;
   pathRequest?.abort();
   const request=new AbortController();pathRequest=request;pathKey=key;pathData=null;
   const params=queryScope();params.set('path',key);
   $('viz').setAttribute('aria-busy','true');$('viz').textContent='正在读取所选分支的到达记录…';
   api('/path-analysis/report?'+params,'GET',undefined,request.signal).then(result=>{
     if(request.signal.aborted || lifetime.signal.aborted)return;
     pathData=result.stats;
     if(mode==='graph' && key===JSON.stringify(path)){
       drawGraph();
       if(delayedDialog?.key===key){const saved=delayedDialog;delayedDialog=null;reopen(saved.dialog)}
     }
   }).catch(error=>{
     if(request.signal.aborted||lifetime.signal.aborted||key!==JSON.stringify(path))return;
     const retry=document.createElement('button');retry.type='button';retry.className='outline';retry.textContent='重新加载';
     retry.onclick=()=>{pathKey='';renderSingle()};
     $('viz').replaceChildren(document.createTextNode('分支数据读取失败。'+error.message+' '),retry);
   }).finally(()=>{
     if(pathRequest===request){pathRequest=null;$('viz')?.removeAttribute('aria-busy')}
   });
 }
 function switchMode(next){if(next!=='table')lastPathMode=next;mode=next;update()}
 function go(id,answer){
   const next=lookup(id);if(!next?.actions.length)return;
   if(answer)path=[...path,{stepId:current.id,actionId:answer}];
   current=next;$('step').value=id;switchMode('graph');
   $('announce').textContent='当前步骤 '+current.title;
 }
 function openOverviewStep(id){
   const s=lookup(id);if(!s)return;
   if(s.actions.length){path=[];tableOrigin=null;go(id);$('show-overview').focus();return}
   const outside=externalTypes.has(s.kind);
   const origins=displaySteps.filter(step=>step.actions.some(a=>a.target===id));
   const reached=stats.steps[s.id]?.reached;
   const fields=[['页面到达',outside?'外部页面，到达未知':Number.isFinite(reached)?fmt(reached)+' 次':'暂无到达记录']];
   if(s.analyticsOutcome==='unsuccessful')fields.push(['排障结果','未自助成功']);
   if(origins.length)fields.push(['来自步骤',origins.map(step=>step.title).join(' / ')]);
   show({type:'overview',id},outside?'全流程 · 外部入口':'全流程 · 步骤详情',s.title,facts(fields));
 }
function metric(label,value,sub,key){const display=typeof value==='number'?fmt(value):esc(value);return '<div class="metric'+(key==='check'?' metric-featured':'')+'"><div class="metric-top">'+label+'<span class="mi">'+icon(key)+'</span></div><div class="metric-num">'+display+'</div><div class="metric-sub">'+sub+'</div></div>'}
function update(){
 $('metrics').innerHTML=metric('文章打开次数',stats.opens,'所选周期内累计打开','open')+
 metric('开始排障次数',stats.starts,'每次重新开始单独计算','start')+
 metric('步骤选项点击',stats.clicksTotal,'包含返回后再次选择','click')+
 metric('自助排障成功率',pct(stats.completed,stats.completed+stats.unsuccessful),
   '到达完成页 <b>'+fmt(stats.completed)+'</b> 次 · 未自助成功 <b>'+fmt(stats.unsuccessful)+'</b> 次',
   'check');
 const empty=!stats.opens && !stats.starts && !stats.clicksTotal && !Object.values(stats.steps).some(step=>step.reached);
 $('overview-tab').setAttribute('aria-pressed',String(mode==='overview'));
 $('graph-tab').setAttribute('aria-pressed',String(mode==='graph'));
 $('list-tab').setAttribute('aria-pressed',String(mode==='table'));
 $('overview-pane').hidden=mode!=='overview';
 $('graph-tab').disabled=!current;
 $('graph-pane').hidden=mode!=='graph'||!current;
 $('list-pane').hidden=mode!=='table';
 $('empty').hidden=!empty;
 $('table-return').lastChild.textContent=lastPathMode==='overview'?'返回全流程':'返回路径图';
 $('back').hidden=!path.length;
 $('root-step').hidden=!current||(current.id===entryStep()?.id&&!path.length);
 $('return-to-table').hidden=!tableOrigin;
 if(mode==='overview')renderOverview($('overview-pane'),{steps:displaySteps,stats,onStep:openOverviewStep});
 if(mode==='table')drawTable();
 if(mode==='graph'&&current)renderSingle();
}
function ribbon(x1,y1,w1,x2,y2,w2,color,g){const m=(x1+x2)/2;const a=y1-w1/2,b=y1+w1/2,c=y2-w2/2,d=y2+w2/2;
 return '<path data-band="'+g+'" fill="'+color+'" fill-opacity=".75" d="M'+x1+' '+a+' C'+m+' '+a+' '+m+' '+c+' '+x2+' '+c+' V'+d+' C'+m+' '+d+' '+m+' '+b+' '+x1+' '+b+' Z"/>'}
let placements=[];
function position(styles){
 const id=placements.push(styles)-1;
 return 'data-placement="'+id+'"';
}
function graphNode(o){return '<button class="node '+(o.cls||'')+'" '+position({left:o.x+'%',width:o.w+'%',top:o.y+'px','min-height':o.h+'px','--c':o.color})+' data-act="'+o.act+'" data-id="'+esc(o.id||'')+'" data-band="'+o.band+'" aria-label="'+esc(o.name+'，'+(o.unknown?'—':fmt(o.value))+' 次，'+(o.sub||'查看详情'))+'"><span class="name">'+esc(o.name)+'</span><span class="nodeval">'+(o.unknown?'—':fmt(o.value))+'<small>'+esc(o.suffix||'次')+'</small></span>'+icon('right','arr')+'</button>'}
function drawGraph(){
 placements=[];
 const s=current,ss=stepStats(s);
 $('trail').hidden=!path.length;
 $('trail').textContent=path.length?'当前路径　'+[...path.map(edge=>edge.stepId),s.id].map(id=>lookup(id)?.title).join('　›　'):'';$('step').value=s.id;
 const rows=s.actions.map(a=>({a,...numbers(s,a),color:branchTone(a)}));
 const all=[...rows,{first:ss.miss,miss:true,color:gray}];const rowH=96,H=56+all.length*rowH+18;
 const x0=2.7,w0=23,x1=39.2,w1=24,x2=77.3,w2=20;const ys=56+all.length*rowH/2-2;
 const thickness=Math.min(98,Math.max(58,all.length*34));let cursor=ys-thickness/2;
 let bands='',nodes=graphNode({name:s.title,value:ss.reached,x:x0,w:w0,y:ys,h:thickness+9,color:'var(--flow-step)',cls:'source',act:'source',band:'all',suffix:'次到达'});
 let mobile='<button type="button" class="mheader" data-act="source" data-id=""><strong>'+esc(s.title)+'</strong><span>'+fmt(ss.reached)+' 次到达</span>'+icon('right')+'</button>';
 all.forEach((r,i)=>{
   const y=56+rowH*(i+.5);const w=ss.reached?thickness*r.first/ss.reached:0;
   if(w)bands+=ribbon((x0+w0)*10,cursor+w/2,w,x1*10,y,w,r.color,i);cursor+=w;
   const name=r.miss?'未记录选择':r.a.label,id=r.a?.id||'';
   nodes+=graphNode({name,value:r.first,x:x1,w:w1,y,h:Math.max(57,w+5),color:r.color,cls:r.miss?'miss':'',act:r.miss?'miss':'action',id,band:i,suffix:'次 · '+pct(r.first,ss.reached)});
   mobile+='<div class="mrow" '+position({'--c':r.color})+'><button data-act="'+(r.miss?'miss':'action')+'" data-id="'+esc(id)+'">'+esc(name)+'<span>'+fmt(r.first)+' · '+pct(r.first,ss.reached)+'</span></button><div class="bar"><i '+position({width:(ss.reached?r.first/ss.reached*100:0)+'%'})+'></i></div>';
   if(!r.miss){
     const observed=observable(r.a)&&Number.isFinite(r.arrived);
     const share=observed?pct(r.arrived,ss.reached):'—';
     const wa=observed&&ss.reached?thickness*r.arrived/ss.reached:0;
     if(wa)bands+=ribbon((x1+w1)*10,y,wa,x2*10,y,wa,r.color,i);
     nodes+=graphNode({name:targetName(r.a),unknown:!observed,value:r.arrived,x:x2,w:w2,y,h:Math.max(57,wa+5),color:r.color,act:'target',id,band:i,suffix:observed?'次到达 · '+share:(external(r.a)?'外部页面':'暂无到达记录')});
     mobile+='<button class="mtarget" data-act="target" data-id="'+esc(id)+'">→ '+esc(targetName(r.a))+' · '+(observed?fmt(r.arrived)+' 次到达 · '+share:'后续未知')+'</button>';
   }mobile+='</div>';
 });
 const axis=(left,n,t)=>'<span class="axis" '+position({left:left+'%'})+'><em>'+n+'</em>'+t+'</span>';
 $('viz').innerHTML='<div class="plot" '+position({height:H+'px'})+'><div class="axes">'+axis(x0,'01','步骤到达')+axis(x1,'02','首次选择')+axis(x2,'03','后续到达')+'</div><svg class="ribbons" viewBox="0 0 1000 '+H+'" preserveAspectRatio="none" aria-hidden="true">'+bands+'</svg>'+nodes+'</div><div class="mobile-paths">'+mobile+'</div>';
 for(const el of $('viz').querySelectorAll('[data-placement]')){
   for(const [key,value] of Object.entries(placements[Number(el.dataset.placement)]))el.style.setProperty(key,value);
 }
 placements=[];
}
function tableRow(s,a){const n=numbers(s,a);return '<tr><td>'+esc(s.title)+'</td><td><button class="table-link" data-row="'+esc(s.id)+'" data-option="'+esc(a.id)+'">'+esc(a.label)+'</button></td><td class="num">'+fmt(stepStats(s).reached)+'</td><td class="num">'+fmt(n.first)+'</td><td class="num">'+fmt(n.clicks)+'</td><td class="num">'+fmt(n.attempts)+'</td><td class="num">'+pct(n.attempts,stepStats(s).reached)+'</td></tr>'}
function drawTable(){
 const filter=$('table-step').value||'all',steps=article.steps.filter(s=>filter==='all'||filter===s.id);
 $('choice-tab').setAttribute('aria-pressed',String(group==='choice'));$('nav-tab').setAttribute('aria-pressed',String(group==='nav'));
 const nav=(stats.nav||[]).filter(n=>filter==='all'||n.stepId===filter);
 const titles=group==='choice'?['步骤','按钮','到达次数','首次选择','总点击','点击的排障次数','选择率']:['步骤','导航操作','总点击','点击的排障次数'];
 const rows=group==='choice'?steps.flatMap(s=>s.actions.map(a=>tableRow(s,a))).join(''):nav.map(n=>'<tr><td>'+esc(lookup(n.stepId)?.title||n.stepId)+'</td><td>'+esc(n.label)+'</td><td class="num">'+fmt(n.clicks)+'</td><td class="num">'+fmt(n.attempts)+'</td></tr>').join('');
 $('table-content').innerHTML='<div class="tablescroll" role="region" aria-label="按钮明细表" tabindex="0"><table><thead><tr>'+titles.map((t,i)=>'<th scope="col" class="'+(i>1?'num':'')+'">'+t+'</th>').join('')+'</tr></thead><tbody>'+rows+'</tbody></table></div><p class="smallnote">'+(!rows?'当前筛选没有按钮记录。':group==='choice'?'明细合并该步骤的全部入口。选择率按到达该步骤的排障中，有过该按钮点击的占比计算。':'返回与重新开始单独计数，不计入步骤选项点击。')+'</p>';
}
const facts=items=>'<dl class="facts">'+items.map(([k,v])=>'<div><dt>'+esc(k)+'</dt><dd>'+esc(v)+'</dd></div>').join('')+'</dl>';

 function selector(el){
   if(!el)return null;
   if(el.id)return '#'+CSS.escape(el.id);
   for(const name of ['overviewStep','act','row']){
     const value=el.dataset[name];
     if(!value)continue;
     const attribute={overviewStep:'overview-step',act:'act',row:'row'}[name];
     let result='[data-'+attribute+'="'+CSS.escape(value)+'"]';
     if(name==='act')result+='[data-id="'+CSS.escape(el.dataset.id||'')+'"]';
     if(name==='row')result+='[data-option="'+CSS.escape(el.dataset.option)+'"]';
     return result;
   }
   return null;
 }
 function focusControl(target){
   if(!target)return;
   const item=Array.from(root.querySelectorAll(target)).find(el=>el.getClientRects().length);
   item?.focus({preventScroll:true});
 }
 function closeDialog(){
   if($('dialog').open)$('dialog').close();
   dialogState=null;focusControl(dialogOrigin);dialogOrigin=null;
 }
 function show(state,kicker,title,body,actions=''){
   dialogState=state;dialogOrigin=control;
   $('dialog-kicker').textContent=kicker;$('dialog-title').textContent=title;
   $('dialog-body').innerHTML=body;
   const label=mode==='overview'?'返回全流程':mode==='graph'?'返回路径图':'返回按钮明细';
   $('dialog-actions').innerHTML='<button id="dialog-return" class="outline">'+icon('back')+label+'</button>'+actions;
   if(!$('dialog').open)$('dialog').showModal();
 }
 function details(s,a){
   const n=numbers(s,a),ss=stepStats(s),target=lookup(a.target);
   const downstream=observable(a)&&Number.isFinite(n.arrived)
     ?[['首次选择后到达目标',fmt(n.arrived)+' 次'],['占当前步骤到达次数',pct(n.arrived,ss.reached)],['首次选择后未记录目标到达',fmt(n.first-n.arrived)+' 次']]
     :[['后续到达',external(a)?'外部页面，到达未知':'暂无到达记录']];
   const button=target?.actions.length?'<button class="primary" data-next="'+esc(a.id)+'">查看后续步骤 '+icon('right')+'</button>':'';
   show({type:'action',step:s.id,action:a.id},'按钮详情 · '+s.title,a.label,
     '<p class="dialog-desc">下一去向 · '+esc(targetName(a))+'</p>'+facts([
       ['到达当前步骤',fmt(ss.reached)+' 次'],['首次选择此项',fmt(n.first)+' 次 · '+pct(n.first,ss.reached)],
       ['选择过此项的排障',fmt(n.attempts)+' 次'],['按钮总点击',fmt(n.clicks)+' 次'],...downstream
     ]),button);
 }
 function handleNode(act,id){
   const s=current,ss=stepStats(s),a=s.actions.find(x=>x.id===id);
   if(act==='source'){
     show({type:act,step:s.id},'步骤详情',s.title,facts([['到达步骤的排障',fmt(ss.reached)+' 次'],['至少选择一个选项',fmt(ss.reached-ss.miss)+' 次'],['未记录选择',fmt(ss.miss)+' 次']]),'<button class="primary" data-table="'+esc(s.id)+'">查看该步骤总明细</button>');return;
   }
   if(act==='miss'){
     show({type:act,step:s.id},'路径详情','未记录选择','<p class="dialog-desc">在所选周期内，到达本步后还没有记录到选项点击。关闭页面、停留阅读或上报缺失均可能出现这种情况。</p>'+facts([['未记录选择',fmt(ss.miss)+' 次'],['占到达本步',pct(ss.miss,ss.reached)]]));return;
   }
   if(!a)return;
   if(act==='target'&&lookup(a.target)?.actions.length){go(a.target,a.id);$('step').focus();return}
   if(act==='target'){
     const n=numbers(s,a);
     const description=external(a)?'外部页面的到达情况未知。':lookup(a.target)?.analyticsOutcome==='unsuccessful'?'这个终点已标记为未自助成功。':'下方显示首次选择后实际到达目标的次数。';
     show({type:act,step:s.id,action:a.id},'后续到达',targetName(a),'<p class="dialog-desc">由「'+esc(a.label)+'」进入。'+description+'</p>'+facts([['首次选择该按钮',fmt(n.first)+' 次'],['随后到达目标',observable(a)&&Number.isFinite(n.arrived)?fmt(n.arrived)+' 次':'未知']]));return;
   }
   details(s,a);
 }
 function explain(){
   show({type:'help'},'统计口径','这些数字如何计算','<dl class="definitions"><dt>一次排障</dt><dd>开始排障时创建一个匿名排障编号。返回上一步沿用该编号，重新开始生成新编号。</dd><dt>全流程总览</dt><dd>每条实线的宽度取决于沿这一分支首次选择后实际到达下一节点的排障次数，占到达来源步骤的排障次数的比例。每个来源步骤单独计算。站外入口可以统计点击，后续到达未知。</dd><dt>单步分析</dt><dd>到达和首次选择按排障编号去重。点击后续步骤后，只查看经所选路径到达的排障。使用步骤下拉框可查看来自全部入口的排障。</dd><dt>按钮明细</dt><dd>总点击包含返回后再次选择。选择率为到达该步骤的排障中，点击过该按钮的占比。一个排障编号可以选择多个按钮。</dd><dt>自助排障成功率</dt><dd>到达完成页次数 ÷（到达完成页次数 + 明确未自助成功次数）。每次排障以首次明确终态计一次。中途退出、仍在进行、结果未知均不计入分母。当分母为零时显示「—」。</dd></dl>');
 }
 function viewState(){
   return {article:article?.id,version,days:$('days').value,step:current?.id,mode,lastPathMode,group,
     path:[...path],filter:$('table-step').value,tableOrigin,dialog:dialogState};
 }
 function reopen(dialog){
   if(!dialog)return;
   if(dialog.type==='help'){explain();return}
   if(dialog.type==='overview'){openOverviewStep(dialog.id);return}
   const s=lookup(dialog.step),a=s?.actions.find(item=>item.id===dialog.action);
   if(dialog.type==='action'&&s&&a){details(s,a);return}
   if(s && current?.id===s.id)handleNode(dialog.type,dialog.action);
 }
 function applyState(state){
   closeDialog();
   current=lookup(state.step) || entryStep();
   path=state.path||[];tableOrigin=state.tableOrigin;
   group=state.group;mode=state.mode;lastPathMode=state.lastPathMode;
   $('table-step').value=state.filter || 'all';
   update();
   if(mode==='graph' && path.length && !pathData && state.dialog){
     // Restore details after the matching branch report returns.
     delayedDialog={key:JSON.stringify(path),dialog:state.dialog};
   }else reopen(state.dialog);
 }
 // Each browser entry retains its own identity, including repeated visits to the same chart.
 const trail=[];
 const historySession=crypto.randomUUID();
 const entryState=view=>({...history.state,melodyAnalysis:view,analysisSession:historySession,analysisIndex:index});
 let index=0,waitingBack=null,delayedDialog=null;
 function replaceEntry(){
   const view=viewState();
   trail.splice(0,trail.length,{view,focus:null});index=0;
   history.replaceState(entryState(view),'');
 }
 function record(returning=false){
   if(!article||loadingReport||$('results').hidden||restoreDepth || waitingBack!==null)return;
   const view=viewState(),same=(v)=>JSON.stringify(v)===JSON.stringify(view);
   if(trail[index] && same(trail[index].view))return;
   if(returning){
     const before=trail.findLastIndex((entry,i)=>i<index && same(entry.view));
     if(before>=0){waitingBack=before;history.go(before-index);return}
   }
   trail.splice(index+1);trail.push({view,focus:null});index=trail.length-1;
   history.pushState(entryState(view),'');
 }
 function pop(event){
   const state=event.state?.melodyAnalysis;
   if(!state || location.hash!=='#analytics' || !catalog.length)return;
   const saved=event.state;
   const candidate=saved.analysisSession===historySession?saved.analysisIndex:-1;
   const found=trail[candidate] && JSON.stringify(trail[candidate].view)===JSON.stringify(state)?candidate:-1;
   if(waitingBack!==null && found===waitingBack){index=found;waitingBack=null;return}
   waitingBack=null;
   if(found>=0)index=found;
   else {trail.splice(0,trail.length,{view:state,focus:null});index=0}
   delayedDialog=null;
   restoreDepth++;
   try{
     if(state.article!==article?.id || state.version!==version || state.days!==$('days').value){
       if(!catalog.some(a=>a.id===state.article))return;
       $('article').value=state.article;$('days').value=state.days;selectVersions(state.version);
       void loadReport(state);return;
     }
     applyState(state);focusControl(trail[index]?.focus);
   }finally{restoreDepth--}
 }
 window.addEventListener('popstate',pop,{signal:lifetime.signal});
 const returns=new Set(['dialog-return','close','back','root-step','return-to-table','show-overview','table-return']);
 for(const type of ['click','change']){
   root.addEventListener(type,e=>{
     const target=e.target.closest('button,select');
     if(!target || $('dialog').contains(target))return;
     control=selector(target);
     if(trail[index])trail[index].focus=control;
   },{capture:true,signal:lifetime.signal});
   root.addEventListener(type,e=>{
     if(['article','days','ver'].includes(e.target.id))return;
     record(returns.has(e.target.closest('button')?.id) || e.target===$('dialog'));
   },{signal:lifetime.signal});
 }
 $('retry').onclick=()=>retryOperation?.();
 $('filter-summary').onclick=()=>{const b=$('filter-summary');b.setAttribute('aria-expanded',String(b.getAttribute('aria-expanded')!=='true'))};
 $('article').onchange=()=>{selectVersions();void loadReport()};
 $('ver').onchange=$('days').onchange=()=>void loadReport();
 $('step').onchange=()=>{path=[];tableOrigin=null;go($('step').value)};
 $('table-step').onchange=drawTable;
 $('overview-tab').onclick=()=>switchMode('overview');$('graph-tab').onclick=()=>switchMode('graph');
 $('list-tab').onclick=()=>switchMode('table');
 $('show-overview').onclick=()=>{const id=current.id;path=[];tableOrigin=null;switchMode('overview');focusControl('[data-overview-step="'+CSS.escape(id)+'"]')};
 $('back').onclick=()=>{
   const edge=path.at(-1);if(!edge)return;
   path=path.slice(0,-1);go(edge.stepId);
   focusControl('[data-act="target"][data-id="'+CSS.escape(edge.actionId)+'"]');
 };
 $('root-step').onclick=()=>{path=[];go(entryStep().id);$('step').focus()};
 $('choice-tab').onclick=()=>{group='choice';drawTable()};$('nav-tab').onclick=()=>{group='nav';drawTable()};
 $('table-content').onclick=e=>{const b=e.target.closest('[data-row]');if(!b)return;const s=lookup(b.dataset.row);details(s,s.actions.find(a=>a.id===b.dataset.option))};
 $('table-return').onclick=()=>{switchMode(lastPathMode);focusControl(mode==='overview'?'#overview-tab':'#step')};
 $('return-to-table').onclick=()=>{
   if(!tableOrigin)return;
   const origin=tableOrigin;tableOrigin=null;path=origin.path;current=lookup(origin.step);
   group=origin.group;lastPathMode=origin.lastPathMode;$('table-step').value=origin.filter;switchMode('table');focusControl(origin.focus);
 };
 $('dialog-actions').onclick=e=>{
   const b=e.target.closest('button');if(!b)return;
   const last=dialogState,focus=dialogOrigin;closeDialog();
   if(b.dataset.next){
     if(mode==='table'){
       tableOrigin={step:current?.id,path:[...path],group,filter:$('table-step').value,focus,lastPathMode};
       path=[];current=lookup(last.step);
     }
     const a=current.actions.find(item=>item.id===b.dataset.next);
     go(a.target,a.id);$('step').focus();
   }
   if(b.dataset.table){group='choice';$('table-step').value=b.dataset.table;switchMode('table');$('table-return').focus()}
 };
 $('viz').onclick=e=>{const item=e.target.closest('[data-act]');if(item)handleNode(item.dataset.act,item.dataset.id)};
 function highlight(band){$('viz').querySelectorAll('.ribbons path').forEach(el=>el.style.opacity=!band||band==='all'||el.dataset.band===band?'1':'.24')}
 for(const type of ['pointerover','focusin'])$('viz').addEventListener(type,e=>highlight(e.target.closest('.node')?.dataset.band));
 for(const type of ['pointerleave','focusout'])$('viz').addEventListener(type,()=>highlight(null));
 $('close').onclick=closeDialog;$('help').onclick=explain;
 $('dialog').addEventListener('cancel',e=>{e.preventDefault();closeDialog();record(true)});
 $('dialog').addEventListener('click',e=>{
   const box=$('dialog').getBoundingClientRect();
   if(e.target===$('dialog')&&(e.clientX<box.left||e.clientX>box.right||e.clientY<box.top||e.clientY>box.bottom))closeDialog();
 });
 // Linked stylesheets can finish after a cached API response. Measure wrapped card heights again.
 root.querySelector('link[rel="stylesheet"]').addEventListener('load',()=>{
   if(stats && !loadingReport && mode==='overview')renderOverview($('overview-pane'),{steps:displaySteps,stats,onStep:openOverviewStep});
 },{once:true,signal:lifetime.signal});
 void loadCatalog(history.state?.melodyAnalysis);
 return {dispose(){
   lifetime.abort();reportRequest?.abort();pathRequest?.abort();
   if($('dialog').open)$('dialog').close();
   disposeOverview($('overview-pane'));root.replaceChildren();
 }};
}
