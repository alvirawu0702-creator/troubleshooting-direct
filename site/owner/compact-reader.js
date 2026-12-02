import {renderStepBody, mediaKind} from './step-body.js';
import {serviceHref, serviceCopy} from './service-links.js';
import {graphTopology, renderCompactGraph, shouldPreferDirectory} from './compact-graph.js';

const params = new URLSearchParams(location.search);
const lang = params.get('lang') === 'zh' || (!params.has('lang') && document.documentElement.lang.startsWith('zh')) ? 'zh' : 'en';
const t = (en, zh) => lang === 'zh' ? zh : en;
const slug = params.get('slug');
const releaseId = params.get('releaseId');
const api = '/api/internal/releases/' + encodeURIComponent(releaseId || '');
const query = '?' + new URLSearchParams({slug:slug || ''});
const articleQuery = new URLSearchParams({lang});
for (const key of ['series','traffic']) if (params.has(key)) articleQuery.set(key,params.get(key));
const validSlug = /^[a-z0-9][a-z0-9-]{0,79}$/.test(slug || '');
const validRelease = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(releaseId || '');
function storedArticleReturn() {
  if(!validSlug||!validRelease) return null;
  try {
    const from = JSON.parse(sessionStorage.getItem('field-guide:compact-origin'));
    if(from?.slug!==slug || from.releaseId!==releaseId || from.lang!==lang ||
       !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(from.token) ||
       typeof from.url!=='string' || !Number.isFinite(from.created) ||
       from.created>Date.now() || Date.now()-from.created>2*60*60*1000)return null;
    const target = new URL(from.url,location.origin);
    if(target.origin!==location.origin || target.username||target.password ||
       target.pathname!=='/guides/'+encodeURIComponent(slug)+'/')return null;
    for(const key of ['lang','series','traffic']){
      if(target.searchParams.getAll(key).length>1)return null;
      let original=target.searchParams.get(key), current=key==='lang'?lang:params.get(key);
      if(key==='lang' && !original)continue;
      if(key==='series'){original=original?.toUpperCase()||null;current=current?.toUpperCase()||null;}
      if(original!==current)return null;
    }
    target.searchParams.set('compactReturn',from.token);
    return target.pathname+target.search+target.hash;
  }catch{return null;}
}
const article = storedArticleReturn() || (validSlug ? '/guides/' + encodeURIComponent(slug) + '/?' + articleQuery : '/?lang=' + lang);
// Positional history only. Keep the frozen release and reader session in the article's own entry.
const historyOwner = '/compact/' + (slug || '') + '/' + (releaseId || '');
function sameArticleSource() {
  if(!document.referrer || !validSlug)return false;
  try {
    const source = new URL(document.referrer);
    return source.origin===location.origin && source.pathname==='/guides/'+encodeURIComponent(slug)+'/';
  } catch {return false;}
}
if (history.state?.compactOwner!==historyOwner)
  history.replaceState({compactOwner:historyOwner,depth:0,fromArticle:sameArticleSource()},'');
const main = document.getElementById('manual');
const back = document.getElementById('back');
const mobile = matchMedia('(max-width:767px)');
const names = {list:t('Node directory','节点目录'), map:t('Full diagram','流程全图'), detail:t('Node details','节点详情'), compact:t('Compact view','精简版')};
const screens = ['list','map','zoom','detail'];
let graph, topology, byId, numbers, incoming, factSources, aborter, destroyGraph, version = 0, preferred, search = '';
let listScroll = 0;
let state = readState();

document.documentElement.lang = lang === 'zh' ? 'zh-CN' : 'en';
back.href = article;
back.textContent = t('Back to article','返回文章');
back.addEventListener('click',event=>{
  const h=history.state;
  if(event.button!==0||event.ctrlKey||event.metaKey||event.shiftKey||event.altKey||
     h?.compactOwner!==historyOwner||!h.fromArticle||!Number.isSafeInteger(h.depth)||h.depth<0||history.length<=h.depth+1)return;
  event.preventDefault();history.go(-h.depth-1);
});
document.getElementById('edition').textContent = names.compact;
const baseTitle = names.compact + ' · Segway-Ninebot Field Guide';
document.title = baseTitle;

function node(tag, cls, value) {
  const el = document.createElement(tag);
  if (cls) el.className = cls;
  if (value != null) el.textContent = value;
  return el;
}
function icon(name, size) {
  const el = node('img','tool-icon');
  el.alt = ''; el.width = el.height = size;
  el.src = '/assets/owner/compact-icons/' + name + '.svg';
  return el;
}
function button(label, handler, cls = 'flat') {
  const el = node('button',cls,label);
  el.type = 'button'; el.addEventListener('click',handler);
  return el;
}
function link(label, href, cls='flat') {
  const el = node('a',cls,label); el.href = href; return el;
}
function external(label, href) {
  const el = link(label, href, 'supplement'); el.target='_blank'; el.rel='noopener noreferrer'; return el;
}
function safeUrl(value) {
  try {const url = new URL(value); return url.protocol === 'https:' && !url.username && !url.password ? url.href : null;} catch {return null;}
}
function readState() {
  const hash = new URLSearchParams(location.hash.slice(1));
  const view = hash.get('view');
  return {view:screens.includes(view) ? view : null, step:hash.get('step')};
}
function rememberList() {if (state.view === 'list') listScroll = window.scrollY;}
function openCurrentView() {
  // A node is a new protected read, including a back/forward or self-loop navigation.
  if (state.view === 'detail' || !graph) return load(false, true);
  render(true);
}
function transition(view, step=null) {
  if (state.view === view && state.step === step) {
    if(view==='detail') openCurrentView();
    return;
  }
  rememberList();
  const url = new URL(location.href);
  url.hash = new URLSearchParams(step == null ? {view} : {view,step});
  const h=history.state;
  history.pushState({compactOwner:historyOwner,depth:(h?.depth||0)+1,fromArticle:h?.fromArticle===true},'',url);
  state = {view,step};
  openCurrentView();
}
function typeOf(s) {
  if (s.kind !== 'step') return s.kind;
  if (s.actor === 'professional') return 'professional';
  return s.scope === 'restricted' ? 'restricted' : 'step';
}
function typeName(s) {
  return ({step:t('Step','步骤'),professional:t('Professional step','专业步骤'),restricted:t('Restricted step','受限步骤'),
    stop:t('Stop','停止'),resolved:t('Resolved','已解决'),complete:t('Complete','完成')})[typeOf(s)] || t('Step','步骤');
}
function facts(record) {
  const values = {confirmed:t('confirmed','已确认'),denied:t('denied','已否定'),unknown:t('unknown','未知')};
  return Object.entries(record || {}).map(([key,val]) => {
    const source = factSources?.get(key)?.get(val);
    // Only an unambiguous label from this published graph describes a condition.
    if (source?.size === 1) return source.values().next().value;
    return key + ' = ' + (values[val] || val);
  }).join(t('; ','，'));
}
function indexFacts(steps) {
  const index=new Map();
  for(const step of steps)for(const action of step.actions||[]){
    for(const [fact,value] of Object.entries(action.sets||{})){
      if(!index.has(fact))index.set(fact,new Map());
      const values=index.get(fact);
      if(!values.has(value))values.set(value,new Set());
      if(action.label)values.get(value).add(action.label);
    }
  }
  return index;
}
function addCondition(root, label, record) {
  const detail = facts(record);
  if (detail) root.append(node('p','fact',label + ' · ' + detail));
}
function sectionTitle(label,count) {
  const el = node('div','section-title');
  el.append(node('h2','',label),node('span','caption',count + t(' items',' 项')));
  return el;
}
function shortTitle() {
  let title=graph.title || names.compact;
  const sample=title.match(/\s*(?:（测试样本）|\(测试样本\)|\(test sample\))\s*$/i);
  if(sample) title=title.slice(0,sample.index).trim();
  const separator=title.indexOf('／');
  return separator>0 ? [title.slice(0,separator),title.slice(separator+1),!!sample] : [title,'',!!sample];
}
function heading(parent) {
  const [title,detail,sample]=shortTitle();
  const top=node('div','article-title');
  const h=node('h1','',title); h.tabIndex=-1; top.append(h);
  if(detail)top.append(node('span','subhead',detail));
  if(sample)top.append(node('span','sample',t('Test sample','测试样本')));
  parent.append(top);
  const meta=[graph.applicability,byId.size+t(' nodes',' 个节点')].filter(Boolean).join('　·　');
  parent.append(node('p','meta hide-mobile',meta));
}
function tabs(parent) {
  const tools=node('div','tools'),tabs=node('nav','tabs');
  tabs.setAttribute('aria-label',t('Reading mode','浏览方式'));
  for(const view of mobile.matches?['list','map']:['map','list']){
    const tab=button(names[view],()=>transition(view),'tab');
    tab.prepend(icon(view==='list'?'list':'layers',18));
    tab.setAttribute('aria-pressed',String(view==='list'?state.view==='list':state.view!=='list'));
    tabs.append(tab);
  }
  tools.append(tabs);
  if(!mobile.matches)tools.append(node('span','caption',state.view==='detail'?numbers.get(state.step)+' / '+byId.get(state.step)?.title:t('Select a node to view its steps and branch conditions','点选节点查看步骤及分支条件')));
  parent.append(tools);
}
function row(step) {
  const el=button('',()=>transition('detail',step.id),'row');
  el.dataset.kind=typeOf(step);
  const copy=node('span','copy');
  const tags=[typeName(step)];
  if(step.id===graph.entry)tags.push(t('Entry','入口'));
  if(topology.unreachable.has(step.id))tags.push(t('Outside entry path','从入口不可达'));
  copy.append(node('b','',step.title),node('small','type',tags.join(' · ')));
  el.append(node('span','num',numbers.get(step.id)),copy,icon('chevron',18));
  return el;
}
function directory(parent) {
  const container=node('section','directory');
  const bar=sectionTitle(t('All nodes','全部节点'),graph.steps.length);
  const rows=node('div','rows');
  function filter(){
    const term=search.trim().toLocaleLowerCase();
    const items=graph.steps.filter(s=>!term||[s.title,s.id,numbers.get(s.id)].some(x=>x.toLocaleLowerCase().includes(term)));
    rows.replaceChildren(...items.map(row));bar.lastElementChild.textContent=items.length+t(' items',' 项');
    if(!items.length)rows.append(node('p','caption',t('No matching nodes.','没有匹配的节点。')));
  }
  container.append(bar);
  if(graph.steps.length>20||topology.unreachable.size||topology.missingTargets.size){
    const input=node('input','search');
    input.type='search';input.placeholder=t('Search node name, ID or number','搜索节点名称、ID 或编号');input.setAttribute('aria-label',input.placeholder);
    input.value=search;input.addEventListener('input',()=>{search=input.value;filter()});container.append(input);
  }
  filter();container.append(rows);parent.append(container);
}
function drawGraph(parent, displayed, selectedId=null) {
  const area=node('div','graph-port');parent.append(area);
  const options={mobile:mobile.matches,zoomed:state.view==='zoom',lang,stepNumbers:numbers,selectedId,onSelect:id=>transition('detail',id)};
  try {
    destroyGraph=renderCompactGraph(area,displayed,options);
  } catch {
    area.classList.add('graph-error');
    area.append(node('p','caption',t('This diagram could not be drawn.','无法排布此流程图。')),button(names.list,()=>transition('list')));
  }
}
function overview(parent) {
  const tool=node('div','graph-help');
  tool.append(node('p','caption',state.view==='zoom'?t('Drag to explore nodes and branches','拖动查看节点和分支'):byId.size+t(' nodes · select one for branches',' 个节点 · 点节点查看分支')),
    button(state.view==='zoom'?t('Fit to screen','适应屏幕'):t('Enlarge','放大看图'),()=>transition(state.view==='zoom'?'map':'zoom')));
  parent.append(tool);drawGraph(parent,graph);
}
function mediaUrl(id) {return api+'/media/'+encodeURIComponent(id)+query;}
function renderPrivateAsset(ref) {
  const fig=node('figure');
  const video=ref.kind==='video';
  const el=node(video?'video':'img');
  if(video){el.controls=true;el.playsInline=true;el.preload='metadata';if(ref.posterAssetId)el.poster=mediaUrl(ref.posterAssetId);}
  else {el.loading='lazy';el.alt=ref.alt||t('Step image','步骤图片');}
  el.src=mediaUrl(ref.assetId);
  const caption=node('figcaption','',ref.alt || '');
  el.addEventListener('error',async()=>{
    caption.textContent=t('Media unavailable','媒体暂时不可用');
    const expected=version;
    try{
      const res=await fetch(el.src,{cache:'no-store',headers:{Range:'bytes=0-0'},signal:aborter?.signal});
      await res.body?.cancel();
      if(expected===version&&[401,403,410].includes(res.status))showError(res.status);
    }catch{/* A detailed status is available when the network returns. */}
  },{once:true});
  fig.append(el,caption);return fig;
}
function renderSupplement(ref) {
  const url=safeUrl(ref.url); return url ? external(ref.title||t('Related material','补充资料'),url) : null;
}
function stepDetails(parent,step) {
  const box=node('section','details');
  if(mobile.matches){
    const nav=node('nav','detail-nav'),links=node('span');
    const backList=button(names.list,()=>transition('list'));backList.prepend(icon('list',18));
    links.append(backList,button(names.map,()=>transition('map')));
    nav.append(links,node('span','caption',shortTitle()[0]));box.append(nav);
  }
  const card=node('article','focus-card');card.dataset.kind=typeOf(step);
  const badge=node('div','eyebrow');badge.append(icon('eye',20),node('span','',t('Node ','节点 ')+numbers.get(step.id)+' · '+typeName(step)));
  const title=node('h2','',step.title);title.tabIndex=-1;card.append(badge,title);
  if(step.safety)card.append(node('h3','',t('Safety','安全提示')),node('p','',step.safety));
  addCondition(card,t('Prerequisites','进入条件'),step.requires);
  card.append(renderStepBody(step,{asset:renderPrivateAsset,link:renderSupplement}));
  for(const ref of step.supplements||[])if(!mediaKind(ref)){const a=renderSupplement(ref);if(a)card.append(a);}
  if(step.question)card.append(node('p','',step.question));
  addCondition(card,t('Stop if any condition matches','任一满足时停止'),step.stopWhen);
  addCondition(card,t('End conditions','结束条件'),step.end?.requires);
  if(step.end && typeof step.end.approved==='boolean')
    card.append(node('p','fact',step.end.approved?t('End rule approved','结束规则已审核'):t('End rule pending approval','结束规则待审核')));
  box.append(card);
  const actions=step.actions||[];
  box.append(sectionTitle(actions.length?t('Next steps','下一步'):t('End of path','流程终点'),actions.length));
  if(!actions.length) box.append(node('p','caption',t('This node has no outgoing actions.','此节点没有后续动作。')));
  const list=node('div','actions'), service=serviceCopy(graph);
  for(const action of actions){
    const internal=action.type==='continue'||action.type==='resolved';
    const target=internal?byId.get(action.target):null;
    const href=internal?null:serviceHref(action.url||graph.service?.[action.type]);
    const item=target?button('',()=>transition('detail',target.id),'row'):href?external('',href):node('div','row');
    item.className='row';item.dataset.actionId=action.id;
    const copy=node('span','copy');copy.append(node('b','',action.label));
    let info=target?'→ '+numbers.get(target.id)+'  '+target.title:internal?t('Missing target node','目标节点缺失'):service[action.type]||t('End of path','流程终点');
    if(!target&&['ticket','store','purchase'].includes(action.type)){
      info=t('External service · ','外部服务 · ')+info;
      if(!href)info+=t(' (link unavailable)','（链接暂不可用）');
    }
    copy.append(node('small',target?'action-target':'external',info));
    addCondition(copy,t('Condition','显示条件'),action.when);
    addCondition(copy,t('Records','记录结果'),action.sets);
    item.append(copy);if(target||href)item.append(icon('chevron',18));list.append(item);
  }
  box.append(list);
  const before=incoming.get(step.id)||[];
  if(before.length){box.append(sectionTitle(t('Previous nodes','前序节点'),before.length));const list=node('div','sources');list.append(...before.map(row));box.append(list);}
  parent.append(box);
}
function detail(parent) {
  const step=byId.get(state.step);
  if(mobile.matches){stepDetails(parent,step);return;}
  const split=node('div','split');parent.append(split);
  const focusNodes=new Set([step.id,...incoming.get(step.id).map(s=>s.id),...(step.actions||[]).map(a=>a.target).filter(id=>byId.has(id))]);
  const local={...graph,entry:incoming.get(step.id)[0]?.id||step.id,steps:graph.steps.filter(s=>focusNodes.has(s.id))};
  drawGraph(split,local,step.id);stepDetails(split,step);
}
function forgetContent(){
  destroyGraph?.();destroyGraph=null;
  main.replaceChildren();main.className='';document.title=baseTitle;
  graph=topology=byId=incoming=numbers=factSources=null;
}
function abandon(){
  version++;aborter?.abort();aborter=null;forgetContent();
}
function showError(code) {
  abandon();main.setAttribute('aria-busy','false');
  const errors={
    400:[t('Invalid article link','文章链接不完整'),t('Return to the article to open its compact view.','请返回文章重新打开精简版。')],
    401:[t('Sign in to read this guide','登录后阅读精简版'),t('Use your authorized store engineer account.','请使用已授权的门店工程师账号登录。')],
    403:[t('Access unavailable','当前账号无法阅读'),t('Check the account’s store permissions with your administrator.','请联系管理员确认账号的门店阅读权限。')],
    404:[t('Guide unavailable','精简版暂不可用'),t('This article or edition is unavailable.','此文章或此版本的精简版暂不可用。')],
    410:[t('This edition was withdrawn','此版本已撤回'),t('Return to the article to check for an available version.','请返回文章查看当前可用版本。')]
  };
  const [title,description]=errors[code] || [t('Unable to load the guide','暂时无法载入'),t('Check your connection and try again.','请检查网络连接后重试。')];
  const box=node('section','status');box.setAttribute('role','status');box.append(node('h1','',title),node('p','',description));
  if(code===401){
    const login='/api/engineer/auth/login?'+new URLSearchParams({returnTo:location.pathname+location.search});
    box.append(link(t('Sign in with Feishu','通过飞书登录'),login,'login'));
  } else if(!errors[code]) box.append(button(t('Try again','重新加载'),()=>load()));
  if(code===403)box.append(button(t('Sign out','退出登录'),logout));
  main.append(box);
}
async function logout() {
  abandon();busy();
  try {
    const me=await fetch('/api/engineer/auth/me',{cache:'no-store'});
    if(!me.ok){showError(me.status);return;}
    const auth=await me.json();
    const res=await fetch('/api/engineer/auth/logout',{method:'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':auth.csrf},body:'{}',cache:'no-store'});
    if(!res.ok){showError(res.status);return;}
    showError(401);
  }catch{showError(503);}
}
function busy(){
  const message=node('p','caption',t('Loading the published version…','正在读取文章版本…'));
  message.setAttribute('role','status');main.setAttribute('aria-busy','true');main.replaceChildren(message);
}
function render(focus=false) {
  if(!graph)return;
  destroyGraph?.();destroyGraph=null;main.replaceChildren();
  if(!state.view)state.view=preferred;
  if(state.view==='detail'&&!byId.has(state.step))state={view:'list',step:null};
  const full=state.view==='map'||state.view==='zoom';
  const screen=node('div',full&&mobile.matches?'fit-screen':'');
  const work=node('div','workspace');
  if(!(mobile.matches&&state.view==='detail'))heading(screen);
  if(!(mobile.matches&&state.view==='detail'))tabs(work);
  screen.append(work);main.append(screen);
  if(state.view==='list')directory(work);else if(full)overview(work);else detail(work);
  const foot=node('footer','session');foot.append(button(t('Sign out','退出登录'),logout));main.append(foot);
  document.title=(state.view==='detail'?byId.get(state.step).title:graph.title)+' · '+names.compact;
  main.setAttribute('aria-busy','false');
  if(focus){window.scrollTo(0,state.view==='list'?listScroll:0);if(state.view!=='list')main.querySelector('.focus-card h2,h1')?.focus({preventScroll:true});}
}
async function load(quiet=false, focus=false) {
  if(document.hidden)return;
  if(!validSlug||!validRelease){showError(400);return;}
  const token=++version;aborter?.abort();aborter=new AbortController();
  if(!quiet){forgetContent();busy();}
  try{
    const res=await fetch(api+'/engineer-view'+query,{credentials:'same-origin',cache:'no-store',signal:aborter.signal});
    if(token!==version)return;
    if(!res.ok){showError(res.status);return;}
    const payload=await res.json();
    if(token!==version)return;
    const g=payload.graph;
    if(payload.slug!==slug||payload.releaseId!==releaseId||!Array.isArray(g?.steps)||!g.steps.length){showError(404);return;}
    if(quiet&&graph)return;
    graph=g;byId=new Map(g.steps.map(s=>[s.id,s]));numbers=new Map(g.steps.map((s,i)=>[s.id,String(i+1).padStart(2,'0')]));
    topology=graphTopology(g);
    incoming=new Map(g.steps.map(s=>[s.id,[]]));
    factSources=indexFacts(g.steps);
    for(const edge of topology.edges)incoming.get(edge.target).push(byId.get(edge.source));
    preferred=shouldPreferDirectory(graph,main.clientWidth)?'list':'map';render(focus);
    if(state.view==='list')window.scrollTo(0,listScroll);
  }catch(error){if(token===version && error.name!=='AbortError')showError(503);}
}
window.addEventListener('popstate',()=>{rememberList();state=readState();openCurrentView();});
window.addEventListener('pagehide',()=>{rememberList();abandon();});
window.addEventListener('pageshow',event=>{if(event.persisted)load();});
document.addEventListener('visibilitychange',()=>{
  if(document.hidden){rememberList();abandon();}else load();
});
window.addEventListener('offline',()=>showError(503));
window.addEventListener('online',()=>load());
mobile.addEventListener('change',()=>render());
setInterval(()=>{if(graph&&!document.hidden)load(true);},60000);
load();

