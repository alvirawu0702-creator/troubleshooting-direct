import {identifySeries, familySlug, journalTitle, journalText} from './journal-series.js';
const $ = id => document.getElementById(id);
const language=document.documentElement.lang === 'zh-CN' ? 'zh' : 'en';
const t=(en,zh)=>language==='en'?en:zh;
const aside=(label,detail)=>t(label+' ('+detail+')',label+'（'+detail+'）');
function inLanguage(path) {
  const url=new URL(path,location.href);
  url.searchParams.set('lang',language);
  return url.pathname+url.search;
}
const stepBodyModule=import('./step-body.js').catch(()=>null);
const [serviceTools,events]=await Promise.all([
  import('./service-links.js').catch(()=>null),
  import('./reader-events.js').then(module=>module.createReaderEvents()).catch(()=>null)
]);
const overviewLabel=$('intro-link').textContent;
const slug=location.pathname.split('/').filter(Boolean).at(-1);
const flowUrl='/api/public/flows/'+encodeURIComponent(slug);
const originKey='field-guide:compact-origin';
function restoreCompactOrigin(){
  const token=new URLSearchParams(location.search).get('compactReturn');
  if(!token)return;
  try{
    const origin=JSON.parse(sessionStorage.getItem(originKey));
    if(!origin || origin.token!==token || origin.slug!==slug || origin.lang!==language ||
      !Number.isFinite(origin.created) || Math.abs(Date.now()-origin.created)>7200000 ||
      !/^[0-9a-f-]{36}$/i.test(origin.releaseId) || !origin.flowId)return;
    const url=new URL(origin.url,location.origin);
    if(url.origin!==location.origin || url.pathname!==location.pathname || url.searchParams.has('compactReturn'))return;
    history.replaceState({slug,language,flowId:origin.flowId,releaseId:origin.releaseId,fromGuide:true,
      run:false,answers:[],trail:[]},'',url.pathname+url.search);
    sessionStorage.removeItem(originKey);
    return Math.max(0,Number(origin.scrollY)||0);
  }catch{/* Storage is optional; the regular article load remains available. */}
}
let compactScroll=restoreCompactOrigin();
const pageUrl=location.pathname+location.search;
function setCompactLink(state) {
  const link=$('compact-link');
  if(!link || document.documentElement.dataset.compact!=='enabled')return;
  const params=new URLSearchParams({slug,releaseId:state.releaseId,lang:language});
  if(series && Object.hasOwn(seriesNames,series))params.set('series',series);
  const currentQuery=new URLSearchParams(location.search);
  const excluded=['review','internal','test','preview'];
  const traffic=excluded.find(flag=>currentQuery.get('traffic')===flag || (currentQuery.has(flag) && !['0','false'].includes(currentQuery.get(flag))));
  if(traffic)params.set('traffic',traffic);
  link.href='/compact/?'+params;
  link.hidden=false;
  link.onclick=event=>{
    if(event.button!==0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey)return;
    try{
      sessionStorage.setItem(originKey,JSON.stringify({token:crypto.randomUUID(),slug,releaseId:state.releaseId,
        lang:language,url:pageUrl,flowId:state.flowId,scrollY:window.scrollY,created:Date.now()}));
    }catch{/* Links also work without tab storage. */}
  };
}
const requestedSeries=identifySeries(new URLSearchParams(location.search).get('series'));
let series=requestedSeries;
const seriesCrumb=$('crumb-series');
const seriesNames=JSON.parse(seriesCrumb.dataset.names);
$('support-crumb').textContent=t('Home','首页');
$('all-series').textContent=t('All series','全部系列');
function seriesUrl(){
  return series?inLanguage('/series/'+familySlug(series)+'/'):inLanguage('/series/');
}
function configureSeriesBack(link){
  link.href=seriesUrl();
  link.textContent=series?t('Back to series guides','返回系列排障列表'):t('Browse all series','浏览全部系列');
}
function setSeries(summary){
  const candidates=(summary.seriesCodes || []).filter(code=>Object.hasOwn(seriesNames,code));
  const validEntry=Object.hasOwn(seriesNames,requestedSeries) && (!candidates.length || candidates.includes(requestedSeries));
  series=validEntry?requestedSeries:candidates.length===1?candidates[0]:null;
  const name=series && seriesNames[series];
  configureSeriesBack(document.querySelector('#unavailable .series-back'));
  const crumb=seriesCrumb.querySelector('a');
  crumb.href=seriesUrl();crumb.textContent=name || '';
  seriesCrumb.hidden=!name;
  $('step-series').textContent=name || '';
  $('step-series').hidden=!name;
  $('overview-series').textContent=name || '';
  $('overview-series').hidden=!name;

}
if(requestedSeries)setSeries({seriesCodes:[]});
const wideReader=matchMedia('(min-width: 741px)');
$('history').open=wideReader.matches;
wideReader.addEventListener('change',()=>{$('history').open=wideReader.matches;});
$('intro-link').href=inLanguage(pageUrl);
$('intro-link').addEventListener('click',event=>{
  if(event.ctrlKey || event.metaKey || event.shiftKey || event.altKey)return;
  event.preventDefault();
  restart('home');
});
let displayed;
function notify(name,state,details) {
  try { return events?.emit(name,state,details); } catch {}
}
function nav(kind) {
  if (displayed) notify('nav_click',displayed.state,{step_id:displayed.view.stepId,answers:displayed.state.answers,action_id:kind});
}
function linkClick(link,action) {
  link.addEventListener('click',action);
  link.addEventListener('auxclick',e=>{if(e.button===1)action();});
}
function nextView(state,changes,via) {
  return {...state,...changes,...(state.analytics && {analytics:{...state.analytics,shown:null,via}})};
}
let request = 0;
let controller;
const mediaUrls=new Set();
const uuid = s => typeof s === 'string' && /^[0-9a-f-]{36}$/i.test(s);

function button(label, action, parent, css = 'answer') {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = css;
  b.textContent = label;
  b.onclick = action;
  parent.append(b);
  return b;
}
function line(text) {
  if (!text) return;
  const p = document.createElement('p');
  p.textContent = text;
  $('body').append(p);
}
function clearView(stage, title) {
  for(const url of mediaUrls) URL.revokeObjectURL(url);
  mediaUrls.clear();
  $('stage').textContent = stage;
  $('run').dataset.kind='loading';
  $('step-title').textContent = title;
  $('question').textContent='';
  for (const id of ['body','actions','controls']) $(id).replaceChildren();
  $('actions').inert=false;
}
function restart(kind='restart') {
  nav(typeof kind==='string'?kind:'restart');
  // Resolve the current release again. Restarting from the article does not count as another article open.
  history.pushState({fromGuide:true},'',pageUrl);
  load(true);
}
async function json(path, signal, body) {
  const options = {signal,cache:'no-store'};
  if (body !== undefined) {
    options.method='POST';
    options.headers={'Content-Type':'application/json'};
    options.body=JSON.stringify({...body,readerVersion:2});
  }
  const res=await fetch(inLanguage(path),options);
  const value=await res.json();
  if (!res.ok) throw Object.assign(new Error(value.error || t('Request failed','请求失败')),{status:res.status,code:value.code});
  return value;
}
function showSummary(s) {
  const title=journalTitle(s.title,language);
  setSeries(s);
  $('flow-title').textContent=title;
  $('guide-heading').textContent=title;
  const sections=journalText(s.description,language).split(/^\s*(Possible causes?|可能原因|故障原因)[：:]?\s*$/im);
  const intro=sections[0].replace(/^\s*(Symptoms?|故障现象|故障表现|现象|症状)[：:]?\s*\n/i,'');
  displayLines($('description'),intro);
  $('cause-box').hidden=sections.length<3;
  if(!$('cause-box').hidden){
    $('cause-title').textContent=sections[1];
    displayLines($('cause'),sections.slice(2).join(''));
  }
  $('crumb-step').textContent=overviewLabel;
  document.title=title+' · Segway Ride Notes';
}
function displayLines(container,text){
  container.replaceChildren();
  let list;
  for(const raw of text.split(/\r?\n/)){
    const value=raw.trim();
    if(!value)continue;
    const entry=/^[-•]\s*(.+)/.exec(value);
    if(entry && !list){list=document.createElement('ul');container.append(list);}
    const node=document.createElement(entry?'li':'p');
    node.textContent=entry?entry[1]:value;
    if(entry)list.append(node);
    else {list=null;container.append(node);}
  }
}
function playback(kind,title,src) {
  const node=document.createElement(kind==='video'?'video':'img');
  if(kind==='video') {node.controls=true;node.playsInline=true;node.preload='none';node.setAttribute('aria-label',title);}
  else {node.alt=title;node.loading='lazy';node.referrerPolicy='no-referrer';}
  node.src=src;return node;
}
function render(view,state,focus,bodyTools) {
  const {answers,releaseId}=state;
  const stages={
    step:t('Step '+(answers.length+1),'第 '+(answers.length+1)+' 步'),stop:t('Stop troubleshooting','停止排障'),
    complete:t('Troubleshooting complete','排障完成'),resolved:t('Result','排障结果'),
    ticket:t('Service request','售后工单'),store:t('Service center','售后门店')
  };
  const serviceTypes = new Set(['ticket','store','purchase']);
  const genericStop = view.kind==='stop' && view.title===serviceTools?.serviceCopy(language).stop;
  const servicePage = serviceTypes.has(view.kind);
  const stepTitle = genericStop ? t('Stop the check','停止检查') : journalText(view.title,language);
  clearView(stages[view.kind],stepTitle);
  $('run').dataset.kind=view.kind;
  $('crumb-step').textContent=$('guide-heading').textContent;
  $('path').replaceChildren();
  const trail=(state.trail||[]).slice(0,answers.length);
  const overviewItem=document.createElement('li');
  button(overviewLabel,()=>restart('home'),overviewItem,'path-link');
  $('path').append(overviewItem);
  trail.forEach((item,index)=>{
    const li=document.createElement('li');
    button(item.title,()=>{
      nav('history');
      history.pushState(nextView(state,{answers:answers.slice(0,index),trail:trail.slice(0,index)}),'',pageUrl+'#run');
      load(true);
    },li,'path-link');
    const small=document.createElement('small');small.className='path-answer';small.textContent=item.label;li.append(small);$('path').append(li);
  });
  const current=document.createElement('li');current.className='is-current';current.setAttribute('aria-current','step');current.textContent=stepTitle;$('path').append(current);
  if (view.professionalRisk) {
    const copy=serviceTools?.professionalRiskNotice?.(language) || {
      title:t('Professional repair step','专业维修操作'),body:t('Read the safety instructions before proceeding.','请先阅读安全说明，再决定是否继续。')
    };
    const warning=document.createElement('aside');
    warning.className='professional-risk';
    warning.setAttribute('aria-label',copy.title);
    const heading=document.createElement('strong');
    heading.textContent=copy.title;
    const message=document.createElement('p');
    message.textContent=copy.body;
    warning.append(heading,message);
    $('body').append(warning);
  }
  if(view.safety){
    const caution=document.createElement('aside');caution.className='professional-risk';
    caution.textContent=view.safety;$('body').append(caution);
  }
  const section=document.createElement('div');
  if(/^(?:note\s*:|important safety warning\s*:|注意[：:]|重要安全警告[：:])/i.test((view.body||'').trim())){
    section.className='professional-risk';
  }
  $('body').append(section);
  const signal=controller.signal;
  const objects=new Map();
  function loadObject(assetId) {
    if(!objects.has(assetId))objects.set(assetId,(async()=>{
      const path='/api/public/releases/'+releaseId+'/media/'+encodeURIComponent(assetId);
      const response=await fetch(inLanguage(path),{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({answers}),cache:'no-store',signal});
      if(!response.ok) throw Error();
      const blob=await response.blob();signal.throwIfAborted();
      const url=URL.createObjectURL(blob);mediaUrls.add(url);return {url,type:blob.type};
    })());
    return objects.get(assetId);
  }
  function videoCard(ref,src,remote,bodyTools) {
    const poster=/^https:\/\//i.test(ref.posterUrl||'')?ref.posterUrl:undefined;
    const card=bodyTools.renderStepVideo({title:ref.alt||ref.title,kind:bodyTools.mediaKind(ref)||'video',src,remote,poster});
    if(ref.posterAssetId && view.media?.some(m=>m.assetId===ref.posterAssetId && m.kind==='image')) {
      loadObject(ref.posterAssetId).then(({url,type})=>{
        if(!signal.aborted && type.startsWith('image/')) bodyTools.setVideoPoster(card,url);
      }).catch(()=>{});
    }
    return card;
  }
  const asset=(ref,bodyTools)=>{
    const figure=document.createElement('figure');
    loadObject(ref.assetId).then(({type,url})=>{
      if(signal.aborted || !figure.isConnected)return;
      if(type.startsWith('video/') && bodyTools?.renderStepVideo)figure.replaceWith(videoCard(ref,url,false,bodyTools));
      else figure.replaceChildren(playback(type.startsWith('video/')?'video':'image',ref.alt,url));
    }).catch(()=>{if(!signal.aborted){
      figure.textContent=aside(ref.alt||ref.title||'',t('Media unavailable','素材暂时无法读取'));
      if(ref.required){$('actions').inert=true;button(t('Reload step','重新加载步骤'),()=>load(true),$('controls'),'back-link');}
    }});
    return figure;
  };
  function supplementNode(ref,bodyTools) {
    const kind=bodyTools?.mediaKind?.(ref) || ref.kind;
    const wrapper=document.createElement(kind?'figure':'p');
    let url;
    try {url=new URL(ref.url);} catch{return wrapper;}
    if (!['https:','http:'].includes(url.protocol) || url.username || url.password) return wrapper;
    if(kind==='video' || kind==='video-page') {
      if(bodyTools?.renderStepVideo)return videoCard(ref,url.href,true,bodyTools);
      if(kind==='video' && url.protocol==='https:')wrapper.append(playback('video',ref.title,url.href));
      else button(t('Watch on original site','在原站播放'),()=>window.open(url.href,'_blank','noopener,noreferrer'),wrapper,'step-video-original');
      return wrapper;
    }
    if (url.hostname.endsWith('.example.com')) {wrapper.textContent=aside(ref.title,t('Demo link','演示地址'));return wrapper;}
    if (url.protocol==='https:' && kind==='image') wrapper.append(playback(kind,ref.title,url.href));
    const link=document.createElement('a');link.textContent=ref.title;
    link.href=url.href;link.target='_blank';link.rel='noreferrer noopener';
    wrapper.append(link);return wrapper;
  }
  const reading=document.createElement('div');
  function renderRichBody(){
    const content=bodyTools.renderStepBody(view,{asset:ref=>asset(ref,bodyTools),link:ref=>supplementNode(ref,bodyTools)});
    for(const p of content.querySelectorAll(':scope > p')){
      if(/^(What to do|操作方法|操作步骤)[：:]?$/i.test(p.textContent.trim()) && p.nextElementSibling?.matches('ol,ul')){
        p.nextElementSibling.classList.add('instructions');
        p.className='guide-sr';
      }
    }
    if(view.kind==='stop' && content.childElementCount===1 && content.textContent.trim()===view.title.trim()){
      content.firstElementChild.textContent=t('Choose how you would like to get help.','请选择适合你的服务方式。');
    }
    section.replaceChildren(content);
    for(const ref of view.supplements||[])if(!bodyTools.mediaKind(ref))reading.append(supplementNode(ref,bodyTools));
  }
  function renderPlainBody(){
    displayLines(section,view.body||'');
    reading.replaceChildren();
    for(const ref of view.media||[])section.append(asset(ref));
    for(const ref of view.supplements||[])(ref.kind?section:reading).append(supplementNode(ref));
  }
  if(!servicePage && !(genericStop && (!view.body || view.body.trim()===view.title.trim()))){
    if(bodyTools){try {renderRichBody();} catch {renderPlainBody();}}
    else renderPlainBody();
  }
  if (view.question!==view.body && view.question!==view.title) $('question').textContent=view.question||'';
  $('body').append(reading);
  if(['complete','resolved'].includes(view.kind) && trail.at(-1)?.label){
    const last=document.createElement('aside');last.className='last-answer';
    const caption=document.createElement('strong');caption.textContent=t('Your last answer','你上一步的选择');
    last.append(caption,document.createTextNode(trail.at(-1).label));$('body').append(last);
  }
  if(servicePage || genericStop || view.actions.some(a=>serviceTypes.has(a.type))){
    const note=document.createElement('details');
    note.className='repair-handoff';
    const label=document.createElement('summary');
    label.textContent=t('Notes for a repair visit','给维修人员的笔记');
    const paragraph=document.createElement('p');
    paragraph.textContent=t('Record the series name, what the display showed and the last check you tried. These details can help a repairer understand what happened.',
      '记下车辆系列、仪表提示和最后做过的检查，方便维修人员了解发生了什么。');
    const observations=document.createElement('ul');
    for(const detail of [series && seriesNames[series],$('flow-title').textContent,trail.at(-1)?.label].filter(Boolean)){
      const item=document.createElement('li'); item.textContent=journalText(detail,language); observations.append(item);
    }
    note.append(label,paragraph,observations);$('body').append(note);
  }
  function serviceIssue(target) {
    if(!serviceTools)return t('Service link temporarily unavailable','服务链接暂时不可用');
    if(!target.linkState && serviceTools.serviceHref(target.url))return '';
    const status=target.linkState || serviceTools.serviceState(target.url);
    if(status==='demo')return t('Demo link','演示地址');
    if(status==='invalid')return t('Invalid link','地址无效');
    return t('Link unavailable','未配置地址');
  }
  if(view.kind==='ticket' || view.kind==='store'){
    const issue=serviceIssue(view);
    if(issue)line(aside(stages[view.kind],issue));
    else {
      const link=document.createElement('a');
      link.className='answer';link.textContent=view.title || stages[view.kind];
      link.href=serviceTools.serviceHref(view.url);
      linkClick(link,()=>nav('external'));
      $('actions').append(link);
    }
  }
  const click=action=>notify('action_click',state,{step_id:view.stepId,action_id:action.id,answers});
  const notice=document.createElement('p');
  notice.setAttribute('role','status');
  let openingService=false;
  async function openService(action) {
    if(openingService || $('actions').inert)return;
    openingService=true;
    click(action);
    notice.textContent=t('Opening the service page…','正在打开服务页面…');
    $('body').append(notice);
    try {
      const next=[...answers,{stepId:view.stepId,actionId:action.id}];
      const timeout=AbortSignal.any([signal,AbortSignal.timeout(9000)]);
      const checked=await json('/api/public/releases/'+releaseId+'/steps/resolve',timeout,{answers:next});
      if(signal.aborted || !section.isConnected || document.hidden || $('actions').inert)return;
      if(checked.releaseId!==releaseId || checked.kind!==action.type || checked.stepId!==view.stepId ||
        (checked.acceptedAnswers!==undefined && checked.acceptedAnswers!==next.length)){
        await load(true);return;
      }
      const issue=serviceIssue(checked);
      if(issue){notice.textContent=issue;return;}
      location.assign(serviceTools.serviceHref(checked.url));
    } catch(error) {
      if(signal.aborted || !section.isConnected)return;
      if([404,410,422].includes(error.status)){await load(true);return;}
      notice.textContent=t('The service page could not be opened. Please try again.','暂时无法打开服务页面，请重试。');
    } finally {openingService=false;}
  }
  for (const a of view.actions) {
    if(a.type==='purchase')continue;
    if(a.type==='ticket' || a.type==='store'){
      const issue=serviceIssue(a);
      const service=button(issue ? aside(a.label,issue) : a.label,()=>openService(a),$('actions'));
      service.disabled=Boolean(issue);
      continue;
    }
    button(a.label,()=>{
      const via=click(a);
      const path=nextView(state,{run:true,answers:[...answers,{stepId:view.stepId,actionId:a.id}],trail:[...trail,{title:view.title,label:a.label}]},via);
      history.pushState(path,'',pageUrl+'#run');
      load(true);
    },$('actions'));
  }
  if(view.kind!=='step'){
    const back=document.createElement('a');
    back.className='series-back';
    configureSeriesBack(back);
    linkClick(back,()=>nav('back'));
    $('controls').append(back);
  }
  button(answers.length?t('Previous step','返回上一步'):t('Back to guide overview','返回流程说明'),()=>{
    nav(answers.length?'back':'home');
    history.pushState(nextView(state,{run:answers.length>0,answers:answers.slice(0,-1),trail:trail.slice(0,-1)}),'',pageUrl+(answers.length?'#run':''));
    load(true);
  },$('controls'),'back-link');
  if (view.kind!=='step' || answers.length>1) button(t('Start over','重新开始'),restart,$('controls'),'restart-link');
  if (state.analytics) {
    const shown=JSON.stringify([view.stepId,view.kind]);
    if (shown!==state.analytics.shown) {
      notify('step_view',state,{step_id:view.stepId,view_kind:view.kind,answers,
        ...(state.analytics.via && {via_event_id:state.analytics.via})});
      state.analytics={...state.analytics,shown,via:null};
      history.replaceState(state,'',location.href);
    }
  }
  displayed={state,view};
  if (focus) $('step-title').focus();
}
async function load(focus=false) {
  if($('compact-link'))$('compact-link').hidden=true;
  const generation=++request;
  displayed=undefined;
  controller?.abort();
  controller=new AbortController();
  const signal=AbortSignal.any([controller.signal,AbortSignal.timeout(9000)]);
  clearView(t('Troubleshooting','自助排障'),t('Loading step…','正在读取步骤…'));
  try {
    let state=history.state;
    if (state?.language!==language || state.slug!==slug || !uuid(state.releaseId) || !Array.isArray(state.answers)) {
      const current=await json(flowUrl,signal);
      state={slug,language,flowId:current.flowId,releaseId:current.releaseId,fromGuide:state?.fromGuide===true,answers:[],run:location.hash==='#run',trail:[]};
      if (generation!==request) return;
      history.replaceState(state,'',pageUrl+location.hash);
    }
    const base='/api/public/releases/'+state.releaseId;
    {
      const s=await json(base,signal);
      if (generation!==request) return;
      if (!s.language || s.language.split('-')[0].toLowerCase()!==language) throw Object.assign(new Error(),{code:'language_mismatch',status:404});
      $('unavailable').hidden=true;
      showSummary(s);
      if (events && !document.hidden && s.flowId) {
        state={...state,flowId:s.flowId,analytics:state.analytics || {attempt:events.newId(),opened:state.fromGuide===true}};
        if (!state.analytics.opened) {
          notify('flow_open',state);
          state.analytics.opened=true;
        }
        if (state.run && !state.analytics.started) {
          notify('flow_start',state);
          state.analytics.started=true;
        }
        history.replaceState(state,'',location.href);
      }
    }
    if(!state.run){
      setCompactLink(state);
      $('intro').hidden=false;$('run').hidden=true;
      if(compactScroll!==undefined){
        const top=compactScroll;
        compactScroll=undefined;
        requestAnimationFrame(()=>window.scrollTo(0,top));
      }
      $('begin').disabled=false;
      $('begin').onclick=()=>{
        $('begin').disabled=true;
        const run=nextView(state,{run:true,answers:[],trail:[]});
        if (state.analytics) {
          // The overview remains in browser history; a later start from it is a new attempt.
          if (state.analytics.started) run.analytics.attempt=events.newId();
          state.analytics.started=true;
          history.replaceState(state,'',pageUrl);
          run.analytics.started=true;
          notify('flow_start',run);
        }
        history.pushState(run,'',pageUrl+'#run');
        load(true);
      };
      if(focus)$('begin').focus();
      return;
    }
    $('run').hidden=false;$('intro').hidden=true;
    const [view,bodyTools]=await Promise.all([json(base+'/steps/resolve',signal,{answers:state.answers}),stepBodyModule]);
    if(generation!==request || document.hidden) return;
    if(Number.isInteger(view.acceptedAnswers)) {
      const answers=state.answers.slice(0,view.acceptedAnswers);
      state=answers.length===state.answers.length?state:nextView(state,{answers});
      history.replaceState(state,'',pageUrl+'#run');
    }
    render(view,state,focus,bodyTools);
  } catch (e) {
    if (generation!==request || document.hidden) return;
    if (e.code==='language_mismatch') {
      $('run').hidden=true;$('intro').hidden=true;
      $('unavailable').hidden=false;
      const heading=$('unavailable').querySelector('h1');
      $('crumb-step').textContent=heading.textContent;
      document.title=heading.textContent+' · Segway Ride Notes';
      for (const id of ['flow-title','description']) $(id).replaceChildren();
      $('intro-link').textContent=overviewLabel;
      $('path').replaceChildren();
      if(focus)heading.focus();
      return;
    }
    $('unavailable').hidden=true;
    $('run').hidden=false;$('intro').hidden=true;$('path').replaceChildren();
    clearView(t('Troubleshooting paused','排障已暂停'),e.status===410?t('This version has been withdrawn','此版本已撤回'):t('This step is unavailable','暂时无法读取步骤'));
    line(e.status===410?t('Start over to open the current published guide.','请从当前发布的流程重新开始。'):
      e.status===422?t('Your saved answers could not be restored. Please start over.','已保存的答案无法继续，请重新开始。'):
      t('Return to the series list to find available guides, or try again later.','请返回系列列表查看当前可用流程，或稍后重试。'));
    if (![404,410,422].includes(e.status)) button(t('Try again','重试'),()=>load(true),$('actions'));
    button(t('Start over','重新开始'),restart,$('controls'),'quiet');
  }
}
function suspend(){
  ++request;
  controller?.abort();
  clearView(t('Troubleshooting paused','排障已暂停'),t('Waiting to reload the step','等待复核步骤'));
}
addEventListener('popstate',()=>{
  nav('browser');
  const current=history.state;
  if(current?.analytics) history.replaceState(nextView(current,{}),'',location.href);
  load(true);
});
const recordBodyLink=e=>{if(e.target.closest?.('a[href],button.step-video-original') && (e.type==='click' || e.button===1))nav('external');};
$('body').addEventListener('click',recordBodyLink);
$('body').addEventListener('auxclick',recordBodyLink);
addEventListener('pagehide',suspend);
addEventListener('pageshow',e=>{if(e.persisted)load();});
document.addEventListener('visibilitychange',()=>{if(document.hidden)suspend();else load();});
load();
