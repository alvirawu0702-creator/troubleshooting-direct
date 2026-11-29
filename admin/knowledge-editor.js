import {renderStepVideo} from './step-body.js';

const allowed = new Set('p div section article br h1 h2 h3 h4 h5 h6 strong b em i u s ol ul li blockquote pre code table thead tbody tfoot tr td th figure figcaption hr sub sup span a img video'.split(' '));
const discard = new Set('script style noscript template object embed form input button select textarea frameset frame svg math head link meta base'.split(' '));
const hosted = /(?:youtu\.be|youtube(?:-nocookie)?\.com|vimeo\.com|bilibili\.com|\.mp4\b|\.webm\b)/i;
export const esc = value => String(value ?? '').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
export const icon = name => '<svg class="kb-icon" aria-hidden="true"><use href="#i-'+name+'"></use></svg>';
export const dateText = value => value ? new Date(value).toLocaleString('zh-CN',{year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit'}) : '—';

function url(value,privateMedia=false) {
  if(!value) return '';
  if(privateMedia && /^\/admin\/api\/knowledge\/media\/[\w-]+\/[\w-]+$/.test(value)) return value;
  try {
    const link=new URL(value);
    if(['http:','https:'].includes(link.protocol) && !link.username && !link.password) return link.href;
  } catch {}
  return '';
}

// User HTML is inert until it has been rebuilt from known tags and attributes.
function cleaned(markup) {
  const template=document.createElement('template'); template.innerHTML=markup || '';
  const result=document.createElement('template');
  const visit=(input,parent)=>{
    if(input.nodeType===Node.TEXT_NODE) {parent.append(document.createTextNode(input.data));return;}
    if(input.nodeType!==Node.ELEMENT_NODE)return;
    const tag=input.localName.toLowerCase();
    if(discard.has(tag))return;
    if(tag==='iframe') {
      const src=url(input.getAttribute('src'));
      if(src){const ref=document.createElement('a');ref.href=src;ref.dataset.kbVideo=src;ref.textContent=input.title||'原文视频';parent.append(ref);}
      return;
    }
    let target=parent;
    if(allowed.has(tag)) {
      const el=document.createElement(tag);
      for(const attr of ['data-kb-asset','data-kb-block','data-kb-poster','data-kb-kind','data-kb-video','data-kb-origin']) {
        if(input.hasAttribute(attr))el.setAttribute(attr,input.getAttribute(attr));
      }
      if(['img','video'].includes(tag)) {
        const src=url(input.getAttribute('src')||input.querySelector('source')?.getAttribute('src'),true);
        if(src)el.setAttribute('src',src);
        if(tag==='img') {
          el.alt=input.getAttribute('alt')||'原文图片';el.loading='lazy';el.referrerPolicy='no-referrer';
        }else {
          el.controls=true;el.preload='none';
          const poster=url(input.getAttribute('poster'),true);if(poster)el.setAttribute('poster',poster);
        }
      }
      if(tag==='a') {
        const href=url(input.getAttribute('href'),true);
        if(href){el.setAttribute('href',href);el.target='_blank';el.rel='noopener noreferrer';}
      }
      if(input.title)el.title=input.title;
      for(const attr of ['colspan','rowspan','start','value']) {
        if(['td','th','ol','li'].includes(tag)&&/^\d{1,5}$/.test(input.getAttribute(attr)||''))el.setAttribute(attr,input.getAttribute(attr));
      }
      parent.append(el);target=el;
    }
    for(const child of input.childNodes)visit(child,target);
  };
  for(const child of template.content.childNodes)visit(child,result.content);
  return result.innerHTML.trim();
}

function showBody(element,html) {
  element.innerHTML=cleaned(html);
  for(const ref of element.querySelectorAll('video,a[data-kb-video],a[href]')) {
    const src=ref.getAttribute('src')||ref.getAttribute('href');
    if(!src || (ref.localName==='a'&&!ref.hasAttribute('data-kb-video')&&!hosted.test(src)))continue;
    const wrapper=document.createElement('div');wrapper.contentEditable='false';
    wrapper.dataset.kbOriginal=ref.outerHTML;
    const kind=ref.localName==='video'||/\.(mp4|webm)\b/i.test(src)?'video':'video-page';
    const poster=url(ref.getAttribute('poster')||ref.dataset.kbPoster,true);
    wrapper.append(renderStepVideo({title:ref.title||ref.textContent,kind,src,remote:!src.startsWith('/'),poster}));
    ref.replaceWith(wrapper);
  }
}
function readBody(element) {
  const copy=element.cloneNode(true);
  for(const media of copy.querySelectorAll('[data-kb-original]')){
    const t=document.createElement('template');t.innerHTML=cleaned(media.dataset.kbOriginal);media.replaceWith(t.content);
  }
  return cleaned(copy.innerHTML);
}
function hasContent(html) {
  const box=document.createElement('template');box.innerHTML=html;
  return !!(box.content.textContent.trim()||box.content.querySelector('img,video,a[data-kb-video]'));
}
const options=items=>items.map(c=>'<option value="'+esc(c.name)+'">'+esc(c.name)+'</option>').join('');
const formats=[['formatBlock','h2','H2','二级标题'],['formatBlock','p','¶','普通段落'],['bold','','B','加粗'],['italic','','I','斜体'],['insertUnorderedList','','• ≡','项目符号'],['insertOrderedList','','1. ≡','编号列表'],['formatBlock','blockquote','❝','引用']];
function base64(file){return new Promise((resolve,reject)=>{const r=new FileReader();r.onload=()=>resolve(String(r.result).split(',')[1]);r.onerror=()=>reject(new Error('无法读取文件，请重新选择。'));r.readAsDataURL(file);});}

export function renderKnowledgeRevision(root,id,snapshot) {
  const version='V'+Number(snapshot.revision);
  root.innerHTML=`<div class="kb-editor kb-snapshot">
    <p class="kb-crumb"><a href="#knowledge">知识</a>　/　历史版本</p>
    <header class="kb-head"><h1>知识历史版本</h1><div class="kb-actions"><a class="kb-btn" href="#knowledge/${encodeURIComponent(id)}">查看当前知识</a></div></header>
    <div class="kb-grid"><article class="kb-panel"><header class="kb-panel-head"><h2>${icon('file')}知识正文</h2><span class="kb-tag">只读 · ${version}</span></header>
    <div class="kb-pad"><h2 class="kb-snapshot-title">${esc(snapshot.title)}</h2><div class="kb-rich" data-revision-body></div></div></article>
    <aside class="kb-panel kb-properties"><header class="kb-panel-head"><h2>${icon('settings')}知识属性</h2></header>
    <div class="kb-pad"><span class="kb-label">知识 ID</span><div class="kb-idbox">${esc(id)}</div>
    <dl class="kb-meta"><div><dt>所属分类</dt><dd>${esc(snapshot.category||'待分类')}</dd></div><div><dt>修订版本</dt><dd>${version}</dd></div>
    <div><dt>修订时间</dt><dd>${esc(dateText(snapshot.updated))}</dd></div></dl></div></aside></div></div>`;
  showBody(root.querySelector('[data-revision-body]'),snapshot.body);
}

export function renderKnowledgeEditor(root,article,{api,categories,saved,generate,openFlow}) {
  const isNew=!article, off=article?.status==='disabled',linked=!!article?.flowIds?.length;
  const titleText=isNew?'新建知识':'知识详情';
  root.innerHTML=`<div class="kb-editor" id="kd-page" data-mode="${isNew?'create':'detail'}">
    <header class="kb-head kb-edit-head"><div class="kb-edit-context"><a href="#knowledge">知识</a><span aria-hidden="true">/</span><h1>${titleText}</h1></div><div class="kb-actions"><a class="kb-btn" href="#knowledge">返回</a>
    <button class="kb-btn" data-kd="save" disabled>保存</button><button class="kb-btn primary-action" data-kd="next">${icon(linked?'flow':'plus')}${linked?'查看排障流':'创建排障流'}</button></div></header>
    <p role="alert" class="kb-error" data-kd="error"></p><div class="kb-grid">
    <section class="kb-panel"><header class="kb-panel-head"><h2>${icon('file')}知识正文</h2><div class="kb-actions"><small class="kb-note" data-kd="changes" hidden>有未保存修改</small><button type="button" class="kb-btn" data-kd="pick">导入 Word</button><input id="kd-file" type="file" accept=".docx" hidden></div></header>
    <div class="kb-pad"><label class="kb-label" for="kd-title">知识标题 <em>*</em></label><textarea class="kb-title" id="kd-title" rows="1" maxlength="200" placeholder="输入知识标题"></textarea>
    <div class="kb-fieldbar"><span class="kb-label">知识内容 <em>*</em></span><div class="kb-segment" role="group" aria-label="知识内容输入方式"><button data-mode="rich" aria-pressed="true">网页内容</button><button data-mode="source" aria-pressed="false">HTML 源码</button></div></div>
    <div class="kb-format" role="toolbar" aria-label="正文格式">${formats.map(([cmd,arg,label,name])=>`<button data-cmd="${cmd}" data-arg="${arg}" type="button" title="${name}" aria-label="${name}">${label}</button>`).join('')}</div>
    <div class="kb-rich" id="kd-body" role="textbox" aria-label="知识正文" aria-multiline="true" contenteditable="true" data-placeholder="在此输入正文，或粘贴网页内容"></div>
    <textarea id="kd-code" class="kb-code" aria-label="HTML 源码" placeholder="在此粘贴 HTML 源码" hidden></textarea>
    <div class="kb-actions kb-import-status"><span class="kb-note" role="status" id="kd-import-status"></span><button class="kb-btn" data-kd="undo" hidden>撤销导入</button></div></div></section>
    <aside class="kb-panel kb-properties"><header class="kb-panel-head"><h2>${icon('settings')}知识属性</h2><span class="kb-tag ${isNew||off?'off':'on'}">${isNew?'未保存':off?'已禁用':'已启用'}</span></header>
    <div class="kb-pad">${off?'<p class="kb-note">已禁用，仍可编辑和保存。恢复启用后可再次生成。</p>':''}<span class="kb-label">知识 ID</span><div class="kb-idbox"><span id="kd-key">${isNew?'保存后分配':esc(article.id)}</span>${isNew?'':'<button class="kb-inline" data-kd="copy">复制</button>'}</div>
    <label class="kb-label" for="kd-cat">所属分类 <em>*</em></label><select id="kd-cat"><option value="">选择所属分类</option>${options(categories)}</select>
    <dl class="kb-meta"><div><dt>当前版本</dt><dd>${isNew?'—':'V'+Number(article.revision)}</dd></div><div><dt>知识来源</dt><dd id="kd-source"></dd></div><div><dt>最近更新</dt><dd>${esc(dateText(article?.updated))}</dd></div><div><dt>关联排障流</dt><dd>${isNew?'—':article.flowIds.length+' 条'}</dd></div></dl></div></aside></div></div>`;
  const pane=root.querySelector('#kd-page'), q=s=>pane.querySelector(s), title=q('#kd-title'), cat=q('#kd-cat'), rich=q('#kd-body'), code=q('#kd-code'),error=q('[data-kd=error]'), status=q('#kd-import-status');
  const saveBtn=q('[data-kd=save]'),next=q('[data-kd=next]'),pick=q('[data-kd=pick]'),file=q('#kd-file'),undoBtn=q('[data-kd=undo]');
  let mode='rich',source=article?.source||'',importId=article?.importId||null,rawPaste=null,undo=null,busy=false,dirty=false;
  let saveKey=crypto.randomUUID(),lastPayload='',importKey=crypto.randomUUID(),disposed=false;
  title.value=article?.title||'';cat.value=article?.category||'';
  showBody(rich,article?.body||'');
  const originalBody=readBody(rich);
  const currentBody=()=>mode==='rich'?readBody(rich):cleaned(code.value);
  function refresh() {
    const html=currentBody(), meaningful=hasContent(html);
    dirty=title.value!==(article?.title||'')||cat.value!==(article?.category||'')||(html!==originalBody&&(meaningful||!!originalBody))||importId!==(article?.importId||null);
    const valid=!!title.value.trim()&&!!cat.value&&meaningful;
    saveBtn.disabled=busy||!valid||!dirty;next.disabled=busy||(!linked&&(off||!valid));
    pick.disabled=busy;q('[data-kd=changes]').hidden=!dirty;
    q('#kd-source').textContent=source==='Word'?'Word 文档':source==='HTML'||meaningful?'HTML 页面':'—';
  }
  function setMode(want) {
    if(mode!==want){if(want==='rich')showBody(rich,code.value);else code.value=readBody(rich);mode=want;}
    rich.hidden=mode!=='rich';q('.kb-format').hidden=rich.hidden;code.hidden=!rich.hidden;
    pane.querySelectorAll('button[data-mode]').forEach(b=>b.setAttribute('aria-pressed',String(b.dataset.mode===mode)));
  }
  for(const b of pane.querySelectorAll('button[data-mode]'))b.onclick=()=>{setMode(b.dataset.mode);refresh();(rich.hidden?code:rich).focus();};
  for(const b of pane.querySelectorAll('[data-cmd]')) {
    b.onmousedown=e=>e.preventDefault();
    b.onclick=()=>{rich.focus();document.execCommand(b.dataset.cmd,false,b.dataset.arg||null);refresh();};
  }
  function recordPaste(html) {if(!article&&!importId&&!rawPaste&&html&&!hasContent(currentBody()))rawPaste=html;}
  rich.onpaste=e=>{
    e.preventDefault();const text=e.clipboardData?.getData('text/plain')||'';
    const html=e.clipboardData?.getData('text/html')||(/^\s*<(?:\w+|!doctype)\b/i.test(text)?text:text.split(/\r?\n/).map(line=>'<p>'+esc(line)+'</p>').join(''));
    recordPaste(html);const fragment=document.createElement('div');showBody(fragment,html);
    const range=getSelection()?.rangeCount?getSelection().getRangeAt(0):null;
    if(range&&rich.contains(range.commonAncestorContainer)){
      const frag=document.createDocumentFragment(),last=fragment.lastChild;
      frag.append(...fragment.childNodes);range.deleteContents();range.insertNode(frag);
      if(last){range.setStartAfter(last);range.collapse(true);getSelection().removeAllRanges();getSelection().addRange(range);}
    }else rich.append(...fragment.childNodes);
    rich.dispatchEvent(new Event('input'));
  };
  code.addEventListener('paste',e=>recordPaste(e.clipboardData?.getData('text/plain')));
  rich.ondrop=e=>e.preventDefault();
  for(const field of [title,cat,rich,code])field.oninput=()=>{if(field!==cat){undo=null;undoBtn.hidden=true;}error.textContent='';refresh();};
  pick.onclick=()=>file.click();
  file.onchange=async()=>{
    const doc=file.files[0];file.value='';if(!doc)return;
    if(!/\.docx$/i.test(doc.name)||doc.size>10*1024*1024){error.textContent='请选择 10 MB 以内的 .docx 文档。';return;}
    busy=true;error.textContent='';status.textContent='正在导入 Word…';refresh();
    try{
      const data=await api('/knowledge/import','POST',{kind:'docx',filename:doc.name,base64:await base64(doc),requestKey:crypto.randomUUID()});
      if(disposed)return;
      undo={title:title.value,html:currentBody(),mode,source,importId,rawPaste};
      setMode('rich');showBody(rich,data.body);if(!title.value.trim())title.value=data.title;
      importId=data.importId;source='Word';rawPaste=null;undoBtn.hidden=false;
      status.textContent=['已导入 '+doc.name,...(data.warnings||[])].join(' · ');
    }catch(e){if(!disposed){error.textContent=e.message;status.textContent='';}}
    finally{busy=false;if(!disposed)refresh();}
  };
  undoBtn.onclick=()=>{if(!undo)return;const prior=undo;setMode('rich');showBody(rich,prior.html);title.value=prior.title;source=prior.source;importId=prior.importId;rawPaste=prior.rawPaste;setMode(prior.mode);undo=null;undoBtn.hidden=true;status.textContent='导入已撤销';refresh();};
  function mayLeave(){return !busy&&(!dirty||confirm('有未保存的知识修改，确定放弃并离开吗？'));}
  async function save(andGenerate) {
    if(busy)return;
    if(!dirty&&article){if(andGenerate)await generate(article);return;}
    busy=true;error.textContent='';pane.inert=true;refresh();
    try{
      const html=currentBody(),text=title.value.trim(),sourceHtml=rawPaste||(!article&&!importId&&mode==='source'?code.value:null);
      if(!importId&&sourceHtml){
        const imported=await api('/knowledge/import','POST',{kind:'html',content:sourceHtml,title:text,requestKey:importKey});
        importId=imported.importId;source='HTML';
      }
      const body={title:text,category:cat.value,body:html,...(importId&&{importId}),...(article&&{revision:article.revision})};
      const fingerprint=JSON.stringify(body);if(lastPayload&&fingerprint!==lastPayload)saveKey=crypto.randomUUID();lastPayload=fingerprint;
      const result=await api(article?'/knowledge/'+encodeURIComponent(article.id):'/knowledge',article?'PATCH':'POST',{...body,requestKey:saveKey});
      if(disposed)return;
      dirty=false;busy=false;await saved(result,andGenerate);
    }catch(e){if(!disposed){error.textContent=e.status===409?'保存冲突。当前编辑内容已保留。请在新标签页核对最新版本后再合并修改。':e.message;}}
    finally{busy=false;pane.inert=false;if(!disposed)refresh();}
  }
  saveBtn.onclick=()=>save(false);
  next.onclick=async()=>{try{if(linked)await openFlow(article);else await save(true);}catch(e){error.textContent=e.message;}};
  q('[data-kd=copy]')?.addEventListener('click',async()=>{try{await navigator.clipboard.writeText(article.id);status.textContent='知识 ID 已复制。';}catch{status.textContent='请选中知识 ID 并复制。';}});
  refresh();
  return {canLeave:mayLeave,isDirty:()=>dirty,dispose(){disposed=true;}};
}
