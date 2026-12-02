import * as serviceTools from './service-links.js';

const states = {pending:'待审核',approved:'已通过 · 待发布',published:'已通过 · 已发布',returned:'已退回',cancelled:'已撤销'};
const reviewUrl = id => '#review/'+encodeURIComponent(id);
const readerText={
  zh:{
    step:'第 {n} 步',back:'上一步',restart:'从头试走',retry:'重新加载',loading:'正在加载…',error:'无法加载此步骤。',next:'下一步',safety:'安全提示',complete:'排障完成',resolved:'已解决',
    missing:'未配置地址',invalid:'地址无效',demo:'演示地址',newTab:'在新标签页打开',
    imageAlt:'原文图片',video:'操作视频',play:'播放视频',original:'在原站播放',image:'打开原文图片',videoUnavailable:'视频暂时无法播放。'
  },
  en:{
    step:'Step {n}',back:'Previous step',restart:'Start over',retry:'Retry',loading:'Loading…',error:'This step could not be loaded.',next:'Next step',safety:'Safety warning',complete:'Troubleshooting complete',resolved:'Issue resolved',
    missing:'Link not configured',invalid:'Invalid link',demo:'Demo link',newTab:'Opens in a new tab',
    imageAlt:'Image',video:'Video',play:'Play video',original:'Watch on original site',image:'Open original image',videoUnavailable:'Video unavailable.'
  },
  fr:{
    step:'Étape {n}',back:'Étape précédente',restart:'Recommencer',retry:'Réessayer',loading:'Chargement…',error:'Impossible de charger cette étape.',next:'Étape suivante',safety:'Consigne de sécurité',complete:'Dépannage terminé',resolved:'Problème résolu',
    missing:'Lien non configuré',invalid:'Lien invalide',demo:'Lien de démonstration',newTab:'Ouvre un nouvel onglet',
    imageAlt:'Image',video:'Vidéo',play:'Lire la vidéo',original:'Voir sur le site d’origine',image:'Ouvrir l’image originale',videoUnavailable:'Vidéo indisponible.'
  },
  de:{
    step:'Schritt {n}',back:'Vorheriger Schritt',restart:'Neu beginnen',retry:'Erneut versuchen',loading:'Wird geladen…',error:'Dieser Schritt konnte nicht geladen werden.',next:'Nächster Schritt',safety:'Sicherheitshinweis',complete:'Fehlersuche abgeschlossen',resolved:'Problem behoben',
    missing:'Link fehlt',invalid:'Ungültiger Link',demo:'Demo-Link',newTab:'Öffnet einen neuen Tab',
    imageAlt:'Bild',video:'Video',play:'Video abspielen',original:'Auf der Originalseite ansehen',image:'Originalbild öffnen',videoUnavailable:'Video nicht verfügbar.'
  },
  es:{
    step:'Paso {n}',back:'Paso anterior',restart:'Volver a empezar',retry:'Reintentar',loading:'Cargando…',error:'No se ha podido cargar este paso.',next:'Siguiente paso',safety:'Advertencia de seguridad',complete:'Diagnóstico completado',resolved:'Problema resuelto',
    missing:'Enlace sin configurar',invalid:'Enlace no válido',demo:'Enlace de demostración',newTab:'Se abre en una pestaña nueva',
    imageAlt:'Imagen',video:'Vídeo',play:'Reproducir vídeo',original:'Ver en el sitio original',image:'Abrir imagen original',videoUnavailable:'Vídeo no disponible.'
  },
  it:{
    step:'Passaggio {n}',back:'Passaggio precedente',restart:'Ricomincia',retry:'Riprova',loading:'Caricamento…',error:'Impossibile caricare questo passaggio.',next:'Passaggio successivo',safety:'Avvertenza di sicurezza',complete:'Diagnosi completata',resolved:'Problema risolto',
    missing:'Link non configurato',invalid:'Link non valido',demo:'Link dimostrativo',newTab:'Si apre in una nuova scheda',
    imageAlt:'Immagine',video:'Video',play:'Riproduci video',original:'Guarda sul sito originale',image:'Apri immagine originale',videoUnavailable:'Video non disponibile.'
  },
  pt:{
    step:'Etapa {n}',back:'Etapa anterior',restart:'Recomeçar',retry:'Tentar novamente',loading:'A carregar…',error:'Não foi possível carregar esta etapa.',next:'Próxima etapa',safety:'Aviso de segurança',complete:'Diagnóstico concluído',resolved:'Problema resolvido',
    missing:'Ligação não configurada',invalid:'Ligação inválida',demo:'Ligação de demonstração',newTab:'Abre num novo separador',
    imageAlt:'Imagem',video:'Vídeo',play:'Reproduzir vídeo',original:'Ver no site original',image:'Abrir imagem original',videoUnavailable:'Vídeo indisponível.'
  },
  ja:{
    step:'ステップ {n}',back:'前のステップ',restart:'最初から',retry:'再読み込み',loading:'読み込み中…',error:'このステップを読み込めませんでした。',next:'次のステップ',safety:'安全上の注意',complete:'トラブルシューティング完了',resolved:'問題は解決しました',
    missing:'リンク未設定',invalid:'無効なリンク',demo:'デモ用リンク',newTab:'新しいタブで開く',
    imageAlt:'画像',video:'動画',play:'動画を再生',original:'元のサイトで視聴',image:'元の画像を開く',videoUnavailable:'動画を再生できません。'
  },
  ko:{
    step:'{n}단계',back:'이전 단계',restart:'처음부터',retry:'다시 시도',loading:'불러오는 중…',error:'이 단계를 불러올 수 없습니다.',next:'다음 단계',safety:'안전 주의사항',complete:'문제 해결 절차 완료',resolved:'문제 해결됨',
    missing:'링크 미설정',invalid:'잘못된 링크',demo:'데모 링크',newTab:'새 탭에서 열림',
    imageAlt:'이미지',video:'동영상',play:'동영상 재생',original:'원본 사이트에서 보기',image:'원본 이미지 열기',videoUnavailable:'동영상을 재생할 수 없습니다.'
  },
  nl:{
    step:'Stap {n}',back:'Vorige stap',restart:'Opnieuw beginnen',retry:'Opnieuw proberen',loading:'Laden…',error:'Deze stap kon niet worden geladen.',next:'Volgende stap',safety:'Veiligheidswaarschuwing',complete:'Probleemoplossing voltooid',resolved:'Probleem opgelost',
    missing:'Link ontbreekt',invalid:'Ongeldige link',demo:'Demolink',newTab:'Opent in een nieuw tabblad',
    imageAlt:'Afbeelding',video:'Video',play:'Video afspelen',original:'Bekijken op de oorspronkelijke site',image:'Originele afbeelding openen',videoUnavailable:'Video niet beschikbaar.'
  }
};

function el(tag,text,cls) {
  const item = document.createElement(tag);
  if (text !== undefined) item.textContent = text;
  if (cls) item.className = cls;
  return item;
}
function link(label,href,cls='row-link') {
  const a = el('a',label,cls);
  a.href = href;
  return a;
}
function purchaseLink(action,copy) {
  if(serviceTools && (action.linkState || !serviceTools.serviceHref(action.url))) {
    const state=action.linkState || serviceTools.serviceState(action.url);
    const unavailable=el('button',action.label+' ('+(copy?.[state] || serviceUnavailable(state))+')','secondary');
    unavailable.type='button';unavailable.disabled=true;return unavailable;
  }
  const a=link(action.label,action.url,'secondary');
  a.target='_blank';a.rel='noopener noreferrer';
  a.setAttribute('aria-label',action.label+' ('+(copy?.newTab || '在新标签页打开')+')');
  return a;
}
function button(label,click,cls='secondary') {
  const control=el('button',label,cls);
  control.type='button';
  control.onclick=click;
  return control;
}
function panel(title) {
  const section=el('section',undefined,'panel review-panel');
  section.append(el('h2',title));
  return section;
}
function details(title) {
  const box=el('details',undefined,'config-details');
  box.append(el('summary',title));
  return box;
}
function feedback() {
  const p=el('p',undefined,'feedback');
  p.setAttribute('role','status');
  return p;
}
function showError(status,error) {
  status.classList.add('error');
  const issues=Array.isArray(error.details) ? error.details.map(i=>[i.stepId,i.message].filter(Boolean).join(' · ')).filter(Boolean) : [];
  status.textContent=[error.message,...issues].join('\n');
}
function entry(label,control) {
  const wrap=el('label',undefined,'review-field');
  wrap.append(el('span',label,'field-label'),control);
  return wrap;
}

export function publicationButtons(session,submit,compact=false,updating=false) {
  const review=button('技术审核发布',()=>submit('review'),compact?'row-link flow-submit':'secondary');
  review.disabled=session.mode!=='feishu';
  review.title=review.disabled?'连接企业飞书后可使用技术审核发布':'发送给飞书审批人，通过后自动发布';
  const direct=button(updating?'发布更新':'直接发布',()=>submit('direct'),compact?'row-link flow-submit':'primary');
  direct.title='立即发布当前版本';
  return [review,direct];
}
export function editPublishedButton(api,draftId,status,cls='primary') {
  const edit=button('编辑已发布流程',async()=>{
    if(edit.disabled)return;
    const origin=location.hash;
    edit.disabled=true;edit.setAttribute('aria-busy','true');edit.textContent='正在打开草稿…';
    status.textContent='';status.classList.remove('error');
    try {
      const working=await api('/drafts/'+encodeURIComponent(draftId)+'/edit-published','POST',{});
      if(edit.isConnected && location.hash===origin) location.hash='#draft/'+encodeURIComponent(working.id);
    } catch(error) {
      showError(status,error);
      if(error.status===409) status.append(' ',link('返回排障流资料库','#flows','row-link'));
    }
    finally {edit.disabled=false;edit.removeAttribute('aria-busy');edit.textContent='编辑已发布流程';}
  },cls);
  return edit;
}
export async function publishDraft(api,draftId,revision,mode) {
  const path=mode==='direct'?'publish':'reviews';
  const result=await api('/drafts/'+encodeURIComponent(draftId)+'/'+path,'POST',{revision});
  location.hash=reviewUrl(result.id);
}

export {readerText, reviewBody, purchaseLink};

export function renderSubmission(host,{api,draft,session,reviewFields,getDraft,saveChanges,lock,initialMode}) {
  const id=encodeURIComponent(draft.id), edit='#draft/'+id, updating=Boolean(draft.editBaseReleaseId);
  const heading=el('header',undefined,'tp-heading');
  const back=link('返回编辑',edit,'secondary');
  heading.append(el('h2',updating?'发布排障流更新':'发布排障流'),back);
  const crumb=el('nav',undefined,'tp-crumb');
  crumb.setAttribute('aria-label','当前位置');
  crumb.append(link('排障流资料库','#flows'),' / ',link(draft.graph.title||'草稿',edit),' / 发布检查');
  const summary=el('div',undefined,'tp-summary');
  summary.append(el('strong',draft.graph.title||'未命名排障流'));
  const meta=el('div',undefined,'tp-meta');
  summary.append(meta);
  const columns=el('div',undefined,'tp-columns');
  const checklist=el('section',undefined,'tp-card'), methods=el('section',undefined,'tp-card');
  columns.append(checklist,methods);
  const footer=el('div',undefined,'action-row tp-footer'), status=feedback();
  host.classList.add('tp-publication');
  host.replaceChildren(crumb,heading,summary,columns,status,footer);
  if(reviewFields && !reviewFields.isConnected)host.insertBefore(reviewFields,footer);
  const current=()=>host.contains(columns);
  let selected=initialMode,check,busy=false;
  const confirm=button('提交技术审核',submit,'primary');
  const cancel=link('返回编辑',edit,'secondary');
  footer.append(cancel,confirm);
  if(draft.reviewId)footer.prepend(link(draft.state==='published'?'查看发布结果':'查看最近一次审批',reviewUrl(draft.reviewId),'secondary'));
  if(draft.flow_id)footer.prepend(link('发布记录','#releases/'+encodeURIComponent(draft.flow_id),'secondary'));
  if(draft.editBaseReleaseId && draft.editBaseCurrent===false && draft.activePublishedDraftId)footer.prepend(link('打开当前发布版本','#draft/'+encodeURIComponent(draft.activePublishedDraftId),'secondary'));
  function render(){
    const graph=getDraft().graph;
    meta.replaceChildren(...[['适用系列',(graph.seriesCodes||[]).join('、')||'未指定'],['语言',serviceTools.articleLanguageLabel(serviceTools.articleLocale(graph))],['本次提交','修订 '+getDraft().revision],['当前活动版本',check?check.activeVersion?'版本 '+check.activeVersion:'暂无':'读取中']].map(([key,value])=>el('span',key+'　'+value)));
    const head=el('div',undefined,'tp-card-head');
    head.append(el('h3','发布前核对'),link('打开双端预览','#preview/'+id+'/'+getDraft().revision,'row-link'));
    checklist.replaceChildren(head);
    if(check){
      for(const row of check.checks){
        const wrap=el('div',undefined,'tp-check'),text=el('div');
        text.append(el('strong',row.label),el('p',row.note));
        if(row.issues.length)text.append(el('p',row.issues.join('\n'),'tp-error'));
        const state=el('span',row.status,'tp-tag '+(row.status==='需修改'?'tp-warn':row.status==='待复核'?'':'tp-good'));
        wrap.append(text,state);checklist.append(wrap);
      }
    }else checklist.append(el('p','正在读取当前修订的检查结果…','tp-note'));
    checklist.append(el('p','技术审核需另行核对原文依据、适用车型和停止排障条件。','tp-note'));
    methods.replaceChildren(el('h3','发布方式','tp-card-head'));
    const approved=check?.approval;
    if(!selected || (selected==='review' && !approved?.available && check))selected=approved?.available?'review':check?'direct':null;
    for(const [mode,label,hint] of [['review','技术审核发布',approved?.connected?'送审锁定当前修订，审批通过后自动发布。':'连接企业飞书并配置审批人后可用。'],['direct',updating?'直接发布更新':'直接发布','立即激活当前修订，网站同步状态可在发布结果查看。']]){
      const choice=el('label',undefined,'tp-choice');
      const radio=el('input');radio.type='radio';radio.name='tp-publication-mode';radio.value=mode;
      radio.checked=selected===mode;radio.disabled=!check || busy || (mode==='review'&&!approved?.available);
      radio.onchange=()=>{selected=mode;sync();};
      const text=el('span');text.append(el('strong',label),el('small',hint));choice.append(radio,text);methods.append(choice);
    }
    if(approved?.connected){
      methods.append(el('p','审批规则　'+(approved.mode==='all'?'全部审批人通过':'任一审批人通过'),'tp-rule'),
        el('p','审批人　'+(approved.names.join('、')||'尚未配置'),'tp-rule'));
    }
    if(check?.block) checkMessage(check.block);
    sync();
  }
  function sync(){
    for(const item of methods.querySelectorAll('.tp-choice'))item.classList.toggle('selected',item.querySelector('input').checked);
    confirm.textContent=selected==='review'?'提交技术审核':updating?'发布更新':'直接发布';
    confirm.disabled=busy || !check || Boolean(check.block) || !session.canEdit || (selected==='review'?!check.approval.available:!check.playable);
  }
  function checkMessage(message){status.textContent=message;status.classList.add('error');}
  async function load(){
    check=undefined;render();
    try{
      const result=await api('/drafts/'+id+'/publication-check');
      if(!current())return;
      if(result.revision!==getDraft().revision){checkMessage('草稿修订已变更，请返回编辑页重新打开。');return;}
      check=result;render();
    }catch(err){
      if(!current())return;
      checkMessage(err.message);
      status.append(' ',button('重试',load,'row-link'));
      checklist.querySelector('.tp-note').textContent='未能取得检查结果。';
    }
  }
  async function submit(){
    if(confirm.disabled || busy)return;
    const revision=check.revision;
    busy=true;lock(true);sync();methods.inert=true;footer.inert=true;
    status.classList.remove('error');status.textContent=selected==='review'?'正在提交技术审核…':'正在发布…';
    try{
      await saveChanges();
      if(getDraft().revision!==revision){await load();if(current())checkMessage('草稿已保存为新的修订，请核对最新检查结果后再次提交。');return;}
      await publishDraft(api,draft.id,revision,selected);
    }catch(err){
      if(current()){
        if(err.status===409)await load();
        showError(status,err);
      }
    }finally{lock(false);busy=false;if(current()){footer.inert=false;methods.inert=false;render();}}
  }
  void load();
}

export function renderInbox(host,rows,dateText,refresh) {
  const header=el('div',undefined,'page-heading');
  header.append(el('h1','我的审核'));
  const list=panel('指派给我的审核单');
  list.append(button('刷新',refresh,'text-button action-end'));
  for (const row of rows) {
    const item=el('div',undefined,'version-row');
    const title=link(row.title || '未命名排障流',reviewUrl(row.id));
    item.append(title,el('span','修订 '+row.revision+' · '+(states[row.state] || row.state)+' · '+dateText(row.createdAt)));
    list.append(item);
  }
  if (!rows.length) list.append(el('p','还没有指派给你的审核单。'));
  host.replaceChildren(header,list);
}

function reviewMedia(body,step,mediaBase,copy) {
  const tools=import('./step-body.js').catch(()=>null);
  for(const ref of step.media || []) {
    const src=mediaBase+'/'+encodeURIComponent(ref.assetId);
    const slot=el('span',ref.alt==='原文视频'?copy.video:ref.alt);body.append(slot);
    Promise.all([tools,import('./step-media.js')]).then(([bodyTools,{mediaPreview,stepPoster}])=>
      slot.replaceWith(mediaPreview(ref.alt,ref.kind||'image',src,false,{bodyTools,copy,poster:stepPoster?.(ref,step,mediaBase)}))).catch(()=>{});
  }
  for(const ref of step.supplements || []) {
    const slot=el('span');body.append(slot);
    Promise.all([tools,import('./step-media.js')]).then(([bodyTools,{mediaPreview,stepPoster}])=>{
      const kind=bodyTools?.mediaKind?.(ref) || ref.kind;
      slot.replaceWith(kind?mediaPreview(ref.title,kind,ref.url,true,{bodyTools,copy,poster:stepPoster?.(ref,step,mediaBase)}):link(ref.title,ref.url));
    }).catch(()=>{slot.textContent=ref.title;});
  }
}
function reviewBody(step,mediaBase,rich,locale='zh') {
  const copy=readerText[locale] || readerText.en;
  const slot=el('div');
  const plain=()=>{
    slot.replaceChildren(...(step.body||'').split(/\n\s*\n/).filter(Boolean).map(text=>el('p',text)));
    reviewMedia(slot,step,mediaBase,copy);
  };
  if(!rich) {plain();return slot;}
  Promise.all([import('./step-body.js'),import('./step-media.js')]).then(([bodyTools,{mediaPreview,stepPoster}])=>{
    const options=ref=>({bodyTools,copy,poster:stepPoster(ref,step,mediaBase)});
    slot.replaceChildren(bodyTools.renderStepBody(step,{
      asset:ref=>mediaPreview(ref.alt,ref.kind||'image',mediaBase+'/'+encodeURIComponent(ref.assetId),false,options(ref)),
      link:ref=>mediaPreview(ref.title,bodyTools.mediaKind(ref),ref.url,true,options(ref))
    }));
    for(const ref of step.supplements||[]) if(!bodyTools.mediaKind(ref))slot.append(link(ref.title,ref.url));
  }).catch(plain);
  return slot;
}

function ownerView(api,path,rich,article) {
  const locale=article.language;
  const serviceCopy=serviceTools.serviceCopy(article);
  const professionalNotice=serviceTools.professionalRiskNotice(article);
  const copy=readerText[locale] || readerText.en;
  // Legacy snapshots can contain these system labels even when the source article is in a different language.
  const defaultLabels={'提交工单':serviceCopy?.ticket,'查找门店':serviceCopy?.store,'购买配件':serviceCopy?.purchase,'下一步':copy.next};
  const section=el('section',undefined,'panel review-panel review-owner');
  section.lang=locale;
  const view=el('article',undefined,'review-step owner-reader'), status=feedback();
  let answers=[],requested=[],requestedService,loading=false;
  const back=button(copy.back,()=>load(answers.slice(0,-1)));
  const reset=button(copy.restart,()=>load([]));
  const retry=button(copy.retry,()=>load(requested,requestedService),'secondary action-end');
  const controls=el('div',undefined,'review-owner-history action-row');
  controls.append(back,reset);
  controls.hidden=true;retry.hidden=true;
  const progress=el('div',undefined,'owner-progress');
  const head=el('div',undefined,'review-owner-head');
  head.append(progress,controls);
  section.append(head,view,status,retry);
  async function load(next,serviceType,moveFocus=true) {
    if(loading)return;
    loading=true;requested=next;requestedService=serviceType;
    view.inert=true;controls.inert=true;view.setAttribute('aria-busy','true');
    status.classList.remove('error');status.textContent=copy.loading;
    retry.hidden=true;
    let focusTarget;
    try {
      const step=await api(path+'/preview','POST',{answers:next});
      if(!section.isConnected)return;
      answers=step.acceptedAnswers===undefined?next:next.slice(0,step.acceptedAnswers);
      if(serviceType===step.kind && step.stepId===next.at(-1)?.stepId && answers.length===next.length && serviceTools?.serviceHref(step.url) && !step.linkState) {
        location.assign(serviceTools.serviceHref(step.url));return;
      }
      const externalStep=step.kind==='ticket' || step.kind==='store';
      const stepNumber=answers.length+(externalStep?0:1);
      const stepLabel=copy.step.replace('{n}',String(stepNumber));
      const headingText=String(step.title || '').trim().toLocaleLowerCase();
      const prefix=stepLabel.toLocaleLowerCase();
      const numberedTitle=headingText.startsWith(prefix) && !/\d/.test(headingText.charAt(prefix.length));
      progress.replaceChildren();
      if (!numberedTitle) progress.append(el('span',stepLabel));
      const outcome={complete:copy.complete,resolved:copy.resolved}[step.kind];
      if(outcome)progress.append(el('span',outcome,'pill'));
      const defaultStop='请停止自助排障并联系售后';
      const stopTitle=step.kind==='stop' && step.title===defaultStop && serviceCopy?.stop;
      const title=el('h2',stopTitle || step.title,'owner-title');
      title.id='owner-preview-title';title.tabIndex=-1;
      view.setAttribute('aria-labelledby',title.id);
      view.replaceChildren(title);
      if(step.professionalRisk || step.safety) {
        const warning=el('aside',undefined,'owner-safety');
        const heading=el('h3',step.professionalRisk?professionalNotice.title:copy.safety);
        heading.id='owner-safety-title';
        warning.setAttribute('aria-labelledby',heading.id);
        warning.append(heading);
        if(step.professionalRisk)warning.append(el('p',professionalNotice.body));
        if(step.safety)warning.append(el('p',step.safety));
        view.append(warning);
      }
      const repeatedStop=step.kind==='stop' && step.body===step.title && (stopTitle || step.title===serviceCopy?.stop);
      const content=reviewBody(repeatedStop?{...step,body:''}:step,'/admin/api'+path+'/media',rich,locale);
      content.classList.add('owner-copy');
      view.append(content);
      const choice=el('div',undefined,'owner-choice');
      if(step.question)choice.append(el('h3',step.question));
      const items=el('div',undefined,'review-actions action-row');
      for (const a of step.actions || []) {
        const label=Object.hasOwn(defaultLabels,a.label)?defaultLabels[a.label] || a.label:a.label;
        if(a.type==='purchase'){items.append(purchaseLink({...a,label},copy));continue;}
        const service=a.type==='ticket' || a.type==='store';
        const control=button(label,()=>load([...answers,{stepId:step.stepId,actionId:a.id}],service?a.type:undefined));
        if(service && serviceTools && !serviceTools.serviceHref(a.url)) {
          const state=a.linkState || serviceTools.serviceState(a.url);
          control.disabled=true;control.textContent+=locale==='zh'?'（'+copy[state]+'）':' ('+copy[state]+')';
        }
        items.append(control);
      }
      if(externalStep) {
        const url=serviceTools?.serviceHref(step.url);
        if(url)items.append(purchaseLink({label:serviceCopy?.[step.kind] || step.title,url},copy));
        else choice.append(el('p',copy[step.linkState || serviceTools?.serviceState(step.url)] || copy.missing));
      }
      choice.append(items);
      choice.hidden=!choice.textContent;
      view.append(choice);
      status.textContent='';
      focusTarget=title;
    } catch(e) {
      if(locale==='zh')showError(status,e);
      else {status.classList.add('error');status.textContent=copy.error;}
      retry.hidden=false;focusTarget=retry;
    }
    finally {
      loading=false;view.inert=false;controls.inert=false;view.removeAttribute('aria-busy');
      controls.hidden=!answers.length;
      if(moveFocus && section.isConnected && !section.closest('[hidden]') &&
        (document.activeElement===document.body || section.contains(document.activeElement)))focusTarget?.focus();
    }
  }
  return {section,start:()=>load([],undefined,false)};
}

function serviceUnavailable(state) {
  return ({demo:'演示地址',invalid:'地址无效',missing:'未配置地址'})[state] || '未配置地址';
}

function decisionPanel(review,{api,refresh},path) {
  const section=el('dialog',undefined,'review-decision');
  const title=el('h2',review.canDecide?'审批排障流':'送审管理');
  title.id='review-decision-title';section.setAttribute('aria-labelledby',title.id);
  section.append(title);
  const form=el('form');
  const choices=el('fieldset',undefined,'decision-choices');
  choices.append(el('legend','审批结果','field-label'));
  for (const [value,label] of [['returned','不通过'],['approved','通过']]) {
    const option=el('label'), radio=el('input');
    radio.type='radio';radio.name='review-decision';radio.value=value;
    option.append(radio,el('span',label));choices.append(option);
  }
  const cancel=el('label',undefined,'decision-cancel');
  if (review.canCancel) {
    const radio=el('input');radio.type='radio';radio.name='review-decision';radio.value='cancelled';
    cancel.append(radio,el('span','撤销本次送审'));
  }
  const selected=()=>form.querySelector('input[name="review-decision"]:checked')?.value || '';
  const reason=el('textarea');reason.rows=3;reason.maxLength=4000;
  const reasonField=entry('原因',reason);
  const rows=el('div');
  const comments=details('按步骤填写退回意见');
  const add=button('添加步骤意见',()=>{
    if (rows.children.length>=128) return;
    const row=el('div',undefined,'review-note');
    const step=el('select');
    for (const [i,s] of review.graph.steps.entries()) step.append(new Option((i+1)+' · '+s.title,s.id));
    const note=el('textarea'); note.rows=2;note.maxLength=2000;
    row.append(entry('步骤',step),entry('修改意见',note),button('移除此条意见',()=>row.remove(),'text-button action-end'));
    rows.append(row);
    step.focus();
  },'secondary action-end');
  comments.append(rows,add);
  add.disabled=!Array.isArray(review.graph?.steps) || !review.graph.steps.length || review.graph.steps.some(s=>!s?.id);
  const submit=el('button','确认提交','primary');
  submit.type='submit';
  const status=feedback();
  if (review.canDecide) form.append(choices);
  if (review.canCancel) form.append(cancel);
  const footer=el('div',undefined,'action-row decision-footer');
  footer.append(button('取消',()=>section.close()),submit);
  form.append(reasonField,comments,status,footer);
  const change=()=>{
    const decision=selected();
    const needReason=['returned','cancelled'].includes(decision);
    reasonField.hidden=!decision;reason.required=needReason;
    reasonField.firstChild.textContent=({approved:'通过原因（选填）',returned:'不通过原因（必填）',cancelled:'撤销原因（必填）'})[decision] || '审批原因';
    reason.setCustomValidity('');
    comments.hidden=decision!=='returned';
    submit.disabled=!decision;
    submit.textContent=({approved:'确认通过',returned:'确认退回并通知提交人',cancelled:'确认撤销本次送审'})[decision] || '确认提交';
  };
  form.addEventListener('change',change);change();
  let busy=false;
  reason.oninput=()=>reason.setCustomValidity('');
  section.oncancel=e=>{if (busy) e.preventDefault();};
  form.onsubmit=async e=>{
    e.preventDefault();
    if (busy) return;
    const decision=selected();
    if (!decision) return;
    if (reason.required && !reason.value.trim()) {
      reason.setCustomValidity('请填写原因。');reason.reportValidity();return;
    }
    const notes=decision==='returned' ? Array.from(rows.children,row=>({stepId:row.querySelector('select').value,text:row.querySelector('textarea').value.trim()})) : [];
    if (notes.some(n=>!n.text)) {showError(status,new Error('请填写每条步骤意见，或移除空白意见。'));return;}
    busy=true;form.inert=true;status.textContent='正在提交决定…';status.classList.remove('error');
    try {
      await api(path+(decision==='cancelled'?'/cancel':'/decisions'),'POST',{revision:review.revision,decision,reason:reason.value.trim(),comments:notes});
      await refresh();
    } catch(error) {
      if (error.status===409) await refresh();
      else showError(status,error);
    } finally {busy=false;form.inert=false;}
  };
  section.append(form);
  return section;
}

function decisionNotes(review) {
  const dialog=el('dialog',undefined,'review-decision');
  const title=el('h2','审批意见');
  title.id='decision-notes-title';dialog.setAttribute('aria-labelledby',title.id);
  dialog.append(title);
  const reasons={...review.voteReasons};
  if (review.reason && review.decided_by) reasons[review.decided_by]=review.reason;
  for (const [id,reason] of Object.entries(reasons)) {
    const member=review.reviewerNames?.[id] || id;
    dialog.append(el('h3',member),el('p',reason,'decision-comment'));
  }
  for (const comment of review.comments || []) {
    const step=review.graph?.steps?.find(s=>s?.id===comment.stepId);
    dialog.append(el('h3',step?.title || comment.stepId),el('p',comment.text,'decision-comment'));
  }
  const footer=el('div',undefined,'action-row decision-footer');
  footer.append(button('关闭',()=>dialog.close()));dialog.append(footer);
  return dialog;
}

export function renderReview(host,initialReview,{api,session}) {
  let review=initialReview;
  const graph=review.graph || {};
  const path='/reviews/'+encodeURIComponent(review.id);
  const locale=serviceTools?.articleLocale?.(graph.language==='und'?{...graph,language:undefined}:graph,initialReview.sourceBlocks) || 'zh';
  const sheet=el('article',undefined,'review-sheet');
  const header=el('header',undefined,'review-header');
  const heading=el('h1',graph.title || '排障流预览');
  heading.id='review-article-title';heading.lang=locale;
  sheet.setAttribute('aria-labelledby',heading.id);
  const actions=el('div',undefined,'view-toolbar review-toolbar');
  const editStatus=feedback();
  const edit=editPublishedButton(api,review.draft_id,editStatus);
  header.append(heading,actions);
  header.append(el('p','文章语种 · '+(serviceTools?.articleLanguageLabel?.(locale) || locale),'hint'));
  if (graph.description) {
    const description=el('p',graph.description,'review-description');
    description.lang=locale;header.append(description);
  }
  header.append(editStatus);
  const owner=ownerView(api,path,session.stepBodies,{...graph,language:locale});
  const controller=new AbortController();
  let timer,dialog;
  function updateActions() {
    dialog?.close();dialog?.remove();dialog=undefined;
    actions.replaceChildren();
    if (review.state==='pending' && (review.canDecide || review.canCancel)) {
      const label=review.canDecide?'审批':'送审管理';
      const trigger=button(label,()=>dialog.showModal(),'primary');
      trigger.setAttribute('aria-haspopup','dialog');actions.append(trigger);
      dialog=decisionPanel(review,{api,refresh:refreshDecision},path);
      sheet.append(dialog);
    } else {
      const label=review.publicationMode==='direct'?'已直接发布':review.state==='pending' && review.votes?.[session.id]==='approved'
        ? '你已通过' : states[review.state] || review.state;
      const hasNotes=review.reason || review.comments?.length || Object.keys(review.voteReasons || {}).length;
      const badge=hasNotes?button(label+' · 查看意见',()=>dialog.showModal()):el('span',label,'review-state');
      if (hasNotes) {
        dialog=decisionNotes(review);sheet.append(dialog);badge.setAttribute('aria-haspopup','dialog');
      }
      badge.dataset.state=review.state;actions.append(badge);
      if(review.state==='published') {
        if(session.canEdit && review.flow_id)actions.append(link('发布记录','#releases/'+encodeURIComponent(review.flow_id),'secondary'));
        const siteLabels={syncing:'网站同步中',retrying:'网站同步重试中',unconfigured:'网站同步未配置',inactive:'非当前网站版本',disabled:'网站已禁用',visible:'车主站已同步'};
        const site=serviceTools.serviceHref(review.siteOrigin);
        if(review.siteState==='visible' && site && review.flowSlug) {
          const href=new URL('/guides/'+encodeURIComponent(review.flowSlug)+'/',site);
          if(locale==='en' || locale==='zh')href.searchParams.set('lang',locale);
          href.searchParams.set('traffic','review');
          const open=link('查看网站页面',href.href,'secondary');
          open.target='_blank';open.rel='noopener noreferrer';actions.append(open);
        } else if(siteLabels[review.siteState]) {
          const status=el('span',siteLabels[review.siteState],'hint');
          status.setAttribute('role','status');actions.append(status);
        }
        if(session.canEdit && review.canEditPublished) actions.append(edit);
      }
    }
  }
  async function refreshDecision() {
    const latest=await api(path,'GET',undefined,controller.signal);
    if (controller.signal.aborted) return;
    review=latest;heading.textContent=latest.graph.title;updateActions();
  }
  sheet.append(header,owner.section);host.replaceChildren(sheet);
  updateActions();owner.start();
  const needsStatus=()=>['pending','approved'].includes(review.state)
    || (review.state==='published' && ['syncing','retrying'].includes(review.siteState));
  async function checkState() {
    if (!document.hidden) {
      try {
        const current=await api(path+'/status','GET',undefined,controller.signal);
        if(!controller.signal.aborted && current.title)heading.textContent=current.title;
        if (!controller.signal.aborted && (current.state!==review.state || current.siteState!==review.siteState)) await refreshDecision();
      } catch { /* The next poll retries transient errors. */ }
    }
    if (!controller.signal.aborted && needsStatus()) timer=setTimeout(checkState,10000);
  }
  if (needsStatus()) timer=setTimeout(checkState,10000);
  return ()=>{controller.abort();clearTimeout(timer);dialog?.close();};
}
