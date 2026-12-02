import {readerText, reviewBody, purchaseLink} from './review.js';
import * as serviceTools from './service-links.js';

function node(tag, value='', cls='') {
  const el=document.createElement(tag);
  el.textContent=value;
  if(cls)el.className=cls;
  return el;
}
function control(label, run, cls='') {
  const el=node('button',label,cls);
  el.type='button';el.onclick=run;return el;
}

export function renderDraftPreview(host,draft,{api,session,onBack}) {
  const graph=draft.graph;
  const locale=serviceTools.articleLocale(graph) || 'en';
  const copy=readerText[locale] || readerText.en;
  const service=serviceTools.serviceCopy(graph);
  const path='/drafts/'+encodeURIComponent(draft.id);
  const controller=new AbortController();
  const root=node('section','','titan-preview');
  const back=node('a','‹  返回流程编辑','tp-back');
  back.href='#draft/'+encodeURIComponent(draft.id);
  if(onBack)back.onclick=event=>{event.preventDefault();onBack();};
  const head=node('div','','tp-heading');
  const name=node('div');name.append(node('h1','排障流预览'),node('p',[graph.title,...(graph.seriesCodes || []),
    serviceTools.articleLanguageLabel(locale)].filter(Boolean).join('  ·  ')));
  const restart=control('重新开始',()=>read([]),'de-button');
  head.append(name,restart);
  const tabs=node('div','','tp-tabs');tabs.setAttribute('role','group');tabs.setAttribute('aria-label','预览设备');
  const board=node('div','','tp-board');
  const labels={both:'双端对照',pc:'仅 PC',h5:'仅 H5'};
  const panes={};
  const notice=node('p','','tp-notice');notice.setAttribute('role','status');
  const retry=control('重新加载',()=>read(lastRequest,pendingHistory),'de-button');retry.hidden=true;
  for(const [key,label] of Object.entries(labels))tabs.append(control(label,()=>setMode(key),'tp-tab'));
  for(const [key,label] of [['pc','PC 网页'],['h5','手机 H5']]) {
    const pane=node('section','','tp-pane tp-'+key),top=node('header','','tp-pane-title');
    top.append(node('h2',label),node('span','车主视角'));
    const article=node('article','','tp-article');
    article.lang=locale;
    const brand=node('div','','tp-brand');
    brand.append(node('strong','Field Guide'),node('span',locale==='zh'?'自助排障':'Field Guide'));
    const contents=node('div','','tp-contents');
    const series=(graph.seriesCodes || []).join(' / ');
    contents.append(node('small',[series,locale==='zh'?'自助排障':'Troubleshooting'].filter(Boolean).join('  /  ')),node('h2',graph.title));
    const viewer=node('div','','tp-step');
    contents.append(viewer);article.append(brand,contents);
    const trail=node('div','','tp-trail');trail.hidden=true;
    pane.append(top,article,trail);board.append(pane);
    panes[key]={pane,viewer,trail};
  }
  root.append(back,head,tabs,notice,retry,board);host.replaceChildren(root);
  let mode='both',busy=false,stale=false,answers=[],history=[],lastRequest=[],pendingHistory=[];
  function setMode(value){
    mode=value;board.dataset.mode=value;
    Object.keys(labels).forEach((k,i)=>tabs.children[i].setAttribute('aria-pressed',String(k===value)));
    Object.entries(panes).forEach(([k,{pane,trail}])=>{
      pane.hidden=value!=='both'&&value!==k;
      if(trail.childNodes.length)trail.hidden=k!=='pc' && value!=='h5';
    });
  }
  function draw(step) {
    const external=step.kind==='ticket'||step.kind==='store';
    const number=answers.length+(external?0:1);
    for(const [device,{viewer,trail}] of Object.entries(panes)) {
      viewer.replaceChildren();const progress=node('div','','tp-progress');
      progress.append(node('span',copy.step.replace('{n}',String(number))));
      const outcome={complete:copy.complete,resolved:copy.resolved}[step.kind];
      if(outcome)progress.append(node('span',outcome));
      const stopTitle=step.kind==='stop' && step.title==='请停止自助排障并联系售后' && service?.stop;
      const title=node('h3',stopTitle||step.title,'tp-step-title');title.tabIndex=-1;
      viewer.append(progress,title);
      if(step.professionalRisk||step.safety){
        const risk=serviceTools.professionalRiskNotice(graph), warning=node('aside','','owner-safety');
        warning.append(node('strong',step.professionalRisk?risk.title:copy.safety));
        if(step.professionalRisk)warning.append(node('p',risk.body));
        if(step.safety)warning.append(node('p',step.safety));viewer.append(warning);
      }
      const repeated=step.kind==='stop' && step.body===step.title && (stopTitle || step.title===service?.stop);
      const body=reviewBody(repeated?{...step,body:''}:step,'/admin/api'+path+'/media',session?.stepBodies===true,locale);
      body.classList.add('owner-copy');viewer.append(body);
      if(step.question)viewer.append(node('h4',step.question));
      const row=node('div','','tp-choices');
      const translated={'提交工单':service?.ticket,'查找门店':service?.store,'购买配件':service?.purchase,'下一步':copy.next};
      for(const a of step.actions || []){
        const label=Object.hasOwn(translated,a.label)?translated[a.label]||a.label:a.label;
        if(a.type==='purchase'){row.append(purchaseLink({...a,label},copy));continue;}
        const btn=control(label,()=>read([...answers,{stepId:step.stepId,actionId:a.id}],[...history,{step:title.textContent,label}],device));
        if(['ticket','store'].includes(a.type) && !serviceTools.serviceHref(a.url)){
          btn.disabled=true;btn.textContent+=' ('+copy[a.linkState || serviceTools.serviceState(a.url)]+')';
        }
        row.append(btn);
      }
      if(external){
        if(serviceTools.serviceHref(step.url))row.append(purchaseLink({label:service?.[step.kind]||step.title,url:step.url},copy));
        else row.append(node('p',copy[step.linkState||serviceTools.serviceState(step.url)]||copy.missing));
      }
      viewer.append(row);
      if(answers.length)viewer.append(control('‹  '+copy.back,()=>read(answers.slice(0,-1),history.slice(0,-1),device),'tp-prev'));
      trail.hidden=device!=='pc' && mode!=='h5';
      trail.replaceChildren(node('span','当前路径'),node('span',[...history.flatMap(h=>[h.step,h.label]),title.textContent].join('  ›  ')));
    }
  }
  async function read(next,trail=[],device){
    if(busy||stale||controller.signal.aborted)return;
    busy=true;lastRequest=next;pendingHistory=trail;board.inert=true;restart.disabled=true;retry.hidden=true;
    notice.textContent=copy.loading;
    try{
      const step=await api(path+'/preview','POST',{revision:draft.revision,answers:next},controller.signal);
      if(controller.signal.aborted)return;
      const length=step.acceptedAnswers??next.length;
      answers=next.slice(0,length);history=trail.slice(0,length);draw(step);notice.textContent='';
      if(device && !panes[device].pane.hidden){board.inert=false;panes[device].viewer.querySelector('h3')?.focus({preventScroll:true});}
    }catch(error){
      if(controller.signal.aborted)return;
      const issues=Array.isArray(error.details)?error.details.map(i=>[i.stepId,i.message].filter(Boolean).join(' · ')):[];
      stale=error.status===409;
      notice.textContent=[error.message||copy.error,...issues].join('\n');retry.hidden=stale;
      if(stale){
        const returnLink=back.cloneNode(true);returnLink.textContent='返回编辑器';
        notice.append(' ',returnLink);tabs.inert=true;
      }
    }finally{busy=false;board.inert=stale;restart.disabled=stale;}
  }
  setMode('both');read([]);
  return ()=>{controller.abort();root.remove();};
}
