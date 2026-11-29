const catalogCache=new WeakMap();
function element(tag,text) {
  const node=document.createElement(tag);
  if (text) node.textContent=text;
  return node;
}
function action(label,run) {
  const node=element('button',label);
  node.type='button';node.className='de-button';node.onclick=run;
  return node;
}
function safeLink(value) {
  try {
    const url=new URL(value);
    return ['https:','http:'].includes(url.protocol) && !url.username && !url.password ? url:null;
  } catch {return null;}
}
export function stepPoster(ref,step,base) {
  if(ref.posterAssetId && step.media?.some(m=>m.assetId===ref.posterAssetId && m.kind==='image')) {
    return base+'/'+encodeURIComponent(ref.posterAssetId);
  }
  const url=safeLink(ref.posterUrl);
  return url?.protocol==='https:'?url.href:undefined;
}
export function mediaPreview(title,kind,src,remote=false,{bodyTools,poster,copy}={}) {
  const video=kind==='video' || kind==='video-page';
  if(copy && video && (title==='原文视频' || title==='操作视频'))title=copy.video;
  if(copy && kind==='image' && title==='原文图片')title=copy.imageAlt;
  const videoOptions={title,kind,src,remote,poster,copy};
  if(video && bodyTools?.renderStepVideo)return bodyTools.renderStepVideo(videoOptions);
  const figure=element('figure');
  figure.className='step-media-preview';
  const url=remote?safeLink(src):null;
  if (!remote || url?.protocol==='https:') {
    if (kind==='video') {
      const player=element('video');
      player.controls=true;player.playsInline=true;player.preload='none';player.src=src;
      player.setAttribute('aria-label',title);figure.append(player);
    } else if (kind==='image') {
      const image=element('img');
      image.loading='lazy';image.alt=title;image.referrerPolicy='no-referrer';image.src=src;
      figure.append(image);
    }
  }
  const videoLabel=copy?.video || '操作视频';
  const caption=element('figcaption',video && /^https?:\/\//i.test(title)?videoLabel:title);
  if(video && url && !figure.querySelector('video'))caption.append(action(copy?.original || '在原站播放',()=>window.open(url.href,'_blank','noopener,noreferrer')));
  if (url && !video) {
    const link=element('a',copy?.image || '打开原文图片');
    link.href=url.href;link.rel='noreferrer noopener';link.target='_blank';caption.append(' ',link);
  }
  figure.append(caption);
  if(video) {
    const fallback=Array.from(figure.children);
    import('./step-body.js').then(({renderStepVideo})=>{
      const card=renderStepVideo(videoOptions);
      fallback.forEach(n=>n.remove());figure.prepend(...card.children);figure.className=card.className;
    }).catch(()=>{});
  }
  return figure;
}
export function renderStepMedia({api,draft,step,graph,editable,onChange,bodyTools}) {
  const section=element('section');
  section.className='step-media';
  let pane=section;
  if(bodyTools) {
    section.classList.add('de-body-section');
    const heading=element('div');heading.className='de-body-heading';
    heading.append(element('h3','操作说明'));section.append(heading);
    if(editable) {
      const field=element('label');field.className='de-field de-body-input';field.hidden=true;
      const title=element('span','正文内容');const area=element('textarea');area.rows=6;area.value=step.body || '';
      const hint=element('small','用空行分段，用「- 」或「1. 」开头写列表。');
      area.oninput=()=>{
        step.body=area.value;
        step.bodyLayout=bodyTools.getBodyLayout(step);
        onChange();draw();
      };
      field.append(title,area,hint);
      const toggle=action('编辑文字',()=>{
        field.hidden=!field.hidden;
        toggle.textContent=field.hidden?'编辑文字':'收起编辑';
        toggle.setAttribute('aria-expanded',String(!field.hidden));
        if(!field.hidden)area.focus();
      });
      toggle.setAttribute('aria-expanded','false');heading.append(toggle);section.append(field);
    }
    pane=element('div');section.append(pane);
  }
  const base='/drafts/'+encodeURIComponent(draft.id);
  let inferKind=bodyTools?.mediaKind;
  let catalog=[];
  const status=element('p');status.setAttribute('role','status');
  const clearGap=key=>{if (graph.gaps) graph.gaps=graph.gaps.filter(value=>value!==key);};
  function bindingsChanged() {
    if(bodyTools) step.bodyLayout=bodyTools.getBodyLayout(step);
    onChange();draw();
  }
  function add(item) {
    const ownerPosterId=catalog.find(m=>m.assetId===item.posterAssetId)?.ownerAssetId;
    const posterBinding=step.media?.find(m=>m.assetId===item.posterAssetId || (ownerPosterId && m.assetId===ownerPosterId));
    const poster={...(item.posterUrl && {posterUrl:item.posterUrl}),...(posterBinding && {posterAssetId:posterBinding.assetId})};
    if(item.assetId) {
      (step.media??=[]).push({assetId:item.ownerAssetId || item.assetId,required:false,alt:item.title,kind:item.kind,sourceBlockId:item.blockId,...poster});
      if(!item.ownerAssetId) {
        const gap='原文素材 '+item.blockId+' 的车主展示授权待核对。';
        if(!(graph.gaps??=[]).includes(gap)) graph.gaps.push(gap);
      }
    } else (step.supplements??=[]).push({title:item.title,url:item.url,kind:item.kind,...poster});
    clearGap('原文素材 '+item.blockId+' 的对应步骤待核对。');
    bindingsChanged();
  }
  function draw() {
    pane.replaceChildren();
    const kindOf=ref=>inferKind?.(ref) || ref.kind;
    const assets=step.media || [],links=(step.supplements || []).filter(kindOf);
    const options=ref=>({bodyTools,poster:stepPoster(ref,step,'/admin/api'+base+'/media')});
    const unbound=catalog.filter(item=>item.assetId
      ? !assets.some(m=>m.assetId===item.assetId || m.sourceBlockId===item.blockId || m.assetId===item.ownerAssetId)
      : item.url && !links.some(m=>m.url===item.url));
    const missing=(Array.isArray(step.unavailableSourceMedia)?step.unavailableSourceMedia:[]).map(id=>catalog.find(item=>item.blockId===id)).filter(Boolean);
    if (!bodyTools && !assets.length && !links.length && !missing.length && !(editable && unbound.length)) return;
    if(!bodyTools) pane.append(element('h3','步骤图片与视频'));
    function assetFigure(ref) {
      const item=catalog.find(item=>item.assetId===ref.assetId || item.ownerAssetId===ref.assetId || item.blockId===ref.sourceBlockId);
      const figure=mediaPreview(ref.alt,ref.kind || item?.kind || 'image','/admin/api'+base+'/media/'+encodeURIComponent(ref.assetId),false,options(ref));
      const controls=mediaControls(figure,ref);
      const actions=element('div');actions.className='action-row';
      if(editable && item && item.assetId===ref.assetId) {
        const rights=element('label','车主展示授权依据');
        const input=element('input');input.type='text';input.maxLength=2000;rights.append(input);rights.className='de-field';
        const approve=action('应用车主展示授权',async()=>{
          const evidence=input.value.trim();
          if(!evidence){input.focus();return;}
          approve.disabled=true;
          try {
            const saved=await api(base+'/source-media','POST',{blockId:item.blockId,rights:evidence});
            item.ownerAssetId=saved.assetId;
            for(const node of graph.steps) if(node.media?.some(m=>m.assetId===item.assetId)) {
              for(const binding of [...node.media,...(node.supplements||[])]) if(binding.posterAssetId===item.assetId)binding.posterAssetId=saved.assetId;
            }
            for(const node of graph.steps) for(const m of node.media || []) {
              if(m.assetId===item.assetId) {
                for(const part of node.bodyLayout || []) if(part.type==='asset' && part.assetId===m.assetId) part.assetId=saved.assetId;
                m.assetId=saved.assetId;
                if(m.sourceBlockId) clearGap('原文素材 '+m.sourceBlockId+' 的车主展示授权待核对。');
              }
            }
            onChange();draw();
          } catch(error){status.textContent=error.message;approve.disabled=false;}
        });
        controls.append(rights);
        actions.append(approve);
      }
      if(editable) actions.prepend(action('移出本步骤',()=>{
        step.media=assets.filter(m=>m!==ref);
        for(const binding of [...step.media,...(step.supplements||[])]) if(binding.posterAssetId===ref.assetId)delete binding.posterAssetId;
        if(ref.sourceBlockId && !graph.steps.some(s=>s.media?.some(m=>m.sourceBlockId===ref.sourceBlockId))) clearGap('原文素材 '+ref.sourceBlockId+' 的车主展示授权待核对。');
        bindingsChanged();
      }));
      if(actions.childElementCount) controls.append(actions);
      return figure;
    }
    function mediaControls(figure,ref) {
      if(!editable || !bodyTools)return figure;
      const settings=element('details');settings.className='de-inline-media-settings';
      settings.append(element('summary','素材设置'));
      const position=bodyTools.mediaPosition(step,ref,()=>{onChange();draw();});
      if(position)settings.append(position);
      figure.append(settings);return settings;
    }
    function linkFigure(item) {
      const figure=mediaPreview(item.title,kindOf(item),item.url,true,options(item));
      const controls=mediaControls(figure,item);
      if(editable) controls.append(action('移出本步骤',()=>{
        step.supplements=step.supplements.filter(m=>m!==item);bindingsChanged();
      }));
      return figure;
    }
    if(bodyTools) {
      const body=bodyTools.renderStepBody(step,{asset:assetFigure,link:linkFigure});
      if(!body.children.length)body.append(element('p','尚未填写操作说明。'));
      pane.append(body);
    } else pane.append(...assets.map(assetFigure),...links.map(linkFigure));
    for (const item of missing) pane.append(element('p',item.blockId+' · '+item.title+' 无法读取，请补充可用素材。'));
    if(editable && unbound.length) {
      const select=element('select');select.setAttribute('aria-label','原文图片或视频');
      select.append(new Option('选择原文图片或视频',''));
      for(const item of unbound) select.append(new Option(item.blockId+' · '+item.title,item.blockId));
      const bind=action('添加到本步骤',()=>{const item=unbound.find(i=>i.blockId===select.value);if(item) add(item);});
      bind.disabled=true;select.onchange=()=>{bind.disabled=!select.value;};
      if(bodyTools) {
        const picker=element('details');picker.className='de-attach-media';
        picker.append(element('summary','插入原文图片或视频'),select,bind);pane.append(picker);
      } else pane.append(select,bind);
    }
    pane.append(status);
  }
  draw();
  if(!inferKind)import('./step-body.js').then(module=>{inferKind=module.mediaKind;draw();}).catch(()=>{});
  if(api) {
    if(!catalogCache.has(draft)) catalogCache.set(draft,api(base+'/source-media').catch(error=>{catalogCache.delete(draft);throw error;}));
    catalogCache.get(draft).then(items=>{catalog=items;draw();}).catch(()=>{ /* Existing bindings remain editable while offline. */ });
  }
  return section;
}
