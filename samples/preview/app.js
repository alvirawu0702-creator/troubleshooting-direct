const $ = id => document.getElementById(id);
const serviceTools=await import('./service-links.js').catch(()=>null);
const flowUrl = '/api/public/flows/'+encodeURIComponent(location.pathname.split('/').pop());
let request = 0;
let controller;
let summary;
const mediaUrls=new Set();
const uuid = s => typeof s === 'string' && /^[0-9a-f-]{36}$/i.test(s);

function button(label, action, parent, css = 'choice') {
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
  $('step-title').textContent = title;
  for (const id of ['body','actions','controls']) $(id).replaceChildren();
  $('actions').inert=false;
}
function restart() {
  // Navigating to the flow entry starts a new session with the current active release.
  history.pushState(null,'',location.pathname);
  load(true);
}
async function json(path, signal, body) {
  const options = {signal,cache:'no-store'};
  if (body !== undefined) {
    options.method='POST';
    options.headers={'Content-Type':'application/json'};
    options.body=JSON.stringify(body);
  }
  const res=await fetch(path,options);
  const value=await res.json();
  if (!res.ok) throw Object.assign(new Error(value.error || '请求失败'),{status:res.status});
  return value;
}
function showSummary(s) {
  const title=s.title.replace(/（测试样本）$/,'');
  const [alarm,...subject]=title.split('／');
  $('flow-title').textContent=alarm;
  $('subject').textContent=subject.join('／');
  $('applicability').textContent=s.applicability;
  $('description').textContent=s.description;
  $('context').hidden=false;
  document.title=title+' · 自助排障';
}
function playback(kind,title,src) {
  const node=document.createElement(kind==='video'?'video':'img');
  if(kind==='video') {node.controls=true;node.playsInline=true;node.preload='none';node.setAttribute('aria-label',title);}
  else {node.alt=title;node.loading='lazy';node.referrerPolicy='no-referrer';}
  node.src=src;return node;
}
function render(view,state,focus) {
  const {answers,releaseId}=state;
  const stages={step:'第 '+(answers.length+1)+' 步',stop:'停止排障',complete:'排障完成',resolved:'排障结果',ticket:'售后工单',store:'售后门店'};
  clearView(stages[view.kind],view.title);
  if (view.professionalRisk) {
    const copy=serviceTools?.professionalRiskNotice?.(summary) || {
      title:'Professional procedure',body:'This step involves risk. Read the safety instructions before proceeding.'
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
  line(view.safety);
  const section=document.createElement('div');
  $('body').append(section);
  const signal=controller.signal;
  const objects=new Map();
  function loadObject(assetId) {
    if(!objects.has(assetId))objects.set(assetId,(async()=>{
      const path='/api/public/releases/'+releaseId+'/media/'+encodeURIComponent(assetId);
      const response=await fetch(path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({answers}),cache:'no-store',signal});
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
    }).catch(()=>{if(!signal.aborted)figure.textContent=ref.alt+'（素材暂时无法读取）';});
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
      else button('在原站播放',()=>window.open(url.href,'_blank','noopener,noreferrer'),wrapper,'step-video-original');
      return wrapper;
    }
    if (url.hostname.endsWith('.example.com')) {wrapper.textContent=ref.title+'（演示地址）';return wrapper;}
    if (url.protocol==='https:' && kind==='image') wrapper.append(playback(kind,ref.title,url.href));
    const link=document.createElement('a');link.textContent=ref.title;
    link.href=url.href;link.target='_blank';link.rel='noreferrer noopener';
    wrapper.append(link);return wrapper;
  }
  const reading=document.createElement('div');
  import('./step-body.js').then(bodyTools=>{
    if(!section.isConnected || signal.aborted)return;
    section.replaceChildren(bodyTools.renderStepBody(view,{asset:ref=>asset(ref,bodyTools),link:ref=>supplementNode(ref,bodyTools)}));
    for(const ref of view.supplements||[])if(!bodyTools.mediaKind(ref))reading.append(supplementNode(ref,bodyTools));
  }).catch(()=>{
    if(!section.isConnected || signal.aborted) return;
    for(const value of (view.body||'').split(/\n\s*\n/)) {
      if(!value || value===view.title)continue;
      const p=document.createElement('p');p.textContent=value;section.append(p);
    }
    for(const ref of view.media||[])section.append(asset(ref));
    for(const ref of view.supplements||[])(ref.kind?section:reading).append(supplementNode(ref));
  });
  if (view.question!==view.body && view.question!==view.title) line(view.question);
  function serviceMessage(state) {
    return ({demo:'演示地址',missing:'未配置地址',invalid:'地址无效'})[state] || '未配置地址';
  }
  if (view.kind==='ticket' || view.kind==='store') {
    let href=serviceTools?.serviceHref(view.url),state=view.linkState || serviceTools?.serviceState(view.url);
    if(!serviceTools && URL.canParse(view.url)) {
      const url=new URL(view.url);
      if(url.hostname==='service.invalid' || url.hostname.endsWith('.example.com'))state='demo';
      else if(url.protocol==='https:' && !url.username && !url.password)href=url.href;
    }
    const label=view.title || serviceTools?.serviceCopy?.(summary)?.[view.kind];
    if(href) {
      const service=document.createElement('a');
      service.className='choice';service.textContent=label;service.href=href;
      $('actions').append(service);
    } else line('当前'+(view.kind==='ticket'?'工单':'门店')+'入口：'+serviceMessage(state)+'。');
  }
  $('body').append(reading);
  const notice=document.createElement('p');notice.setAttribute('role','status');
  async function openService(action) {
    if($('actions').inert)return;
    $('actions').inert=true;notice.textContent='正在打开服务页面…';$('body').append(notice);
    try {
      const next=[...answers,{stepId:view.stepId,actionId:action.id}];
      const timeout=AbortSignal.any([signal,AbortSignal.timeout(9000)]);
      const checked=await json('/api/public/releases/'+releaseId+'/steps/resolve',timeout,{answers:next});
      if(signal.aborted || !section.isConnected || document.hidden)return;
      if(checked.kind!==action.type || checked.stepId!==view.stepId ||
        (checked.acceptedAnswers!==undefined && checked.acceptedAnswers!==next.length)) {await load(true);return;}
      const href=serviceTools.serviceHref(checked.url);
      if(!href || checked.linkState){notice.textContent=serviceMessage(checked.linkState || serviceTools.serviceState(checked.url));return;}
      location.assign(href);
    } catch(error) {
      if(!signal.aborted && section.isConnected) {
        if([404,410,422].includes(error.status)){await load(true);return;}
        notice.textContent='暂时无法打开服务页面，请重试。';
      }
    } finally {if(!signal.aborted && section.isConnected)$('actions').inert=false;}
  }
  for (const a of view.actions) {
    if (a.type==='purchase') {
      if(a.linkState || (serviceTools && !serviceTools.serviceHref(a.url))) {
        const unavailable=button(a.label+'（'+serviceMessage(a.linkState || serviceTools.serviceState(a.url))+'）',()=>{},$('actions'));
        unavailable.disabled=true;continue;
      }
      const link=document.createElement('a');
      link.className='choice purchase';link.textContent=a.label;
      link.href=a.url;link.target='_blank';link.rel='noopener noreferrer';
      link.setAttribute('aria-label',a.label+'（在新标签页打开）');
      $('actions').append(link);
      continue;
    }
    if(serviceTools && (a.type==='ticket' || a.type==='store')) {
      const service=button(a.label,()=>openService(a),$('actions'));
      if(a.linkState || !serviceTools.serviceHref(a.url)) {
        service.disabled=true;service.textContent+='（'+serviceMessage(a.linkState || serviceTools.serviceState(a.url))+'）';
      }
      continue;
    }
    button(a.label,()=>{
      const path={releaseId,answers:[...answers,{stepId:view.stepId,actionId:a.id}]};
      history.pushState(path,'',location.pathname);
      load(true);
    },$('actions'));
  }
  if (answers.length) button('返回上一步',()=>history.back(),$('controls'),'quiet');
  if (view.kind!=='step' || answers.length>1) button('重新开始',restart,$('controls'),'quiet');
  if (focus) $('step-title').focus();
}
async function load(focus=false) {
  const generation=++request;
  controller?.abort();
  controller=new AbortController();
  const signal=AbortSignal.any([controller.signal,AbortSignal.timeout(9000)]);
  clearView('复核当前版本','正在读取步骤…');
  try {
    let state=history.state;
    if (!uuid(state?.releaseId) || !Array.isArray(state.answers)) {
      const current=await json(flowUrl,signal);
      state={releaseId:current.releaseId,answers:[]};
      if (generation!==request) return;
      history.replaceState(state,'',location.pathname);
    }
    const base='/api/public/releases/'+state.releaseId;
    if (summary?.releaseId!==state.releaseId) {
      const s=await json(base,signal);
      if (generation!==request) return;
      summary=s;
      showSummary(s);
    }
    const view=await json(base+'/steps/resolve',signal,{answers:state.answers});
    if(generation!==request || document.hidden) return;
    if(Number.isInteger(view.acceptedAnswers)) {
      state={...state,answers:state.answers.slice(0,view.acceptedAnswers)};
      history.replaceState(state,'',location.pathname);
    }
    render(view,state,focus);
  } catch (e) {
    if (generation!==request || document.hidden) return;
    clearView('排障已暂停',e.status===410?'此版本已撤回':'暂时无法读取步骤');
    line(e.status===410?'请从当前发布的流程重新开始。':e.status===422?'已保存的答案无法继续，请重新开始。':'请确认本地后端仍在运行，然后重试。');
    if (![404,410,422].includes(e.status)) button('重试',()=>load(true),$('actions'));
    button('重新开始',restart,$('controls'),'quiet');
  }
}
function suspend(){
  ++request;
  controller?.abort();
  clearView('排障已暂停','等待复核步骤');
}
addEventListener('popstate',()=>load(true));
addEventListener('pagehide',suspend);
addEventListener('pageshow',e=>{if(e.persisted)load();});
document.addEventListener('visibilitychange',()=>{if(document.hidden)suspend();else load();});
load();
