function el(tag,text,cls){
  const n=document.createElement(tag);
  if(text!==undefined)n.textContent=text;
  if(cls)n.className=cls;
  return n;
}
function link(text,href,cls='row-link'){const n=el('a',text,cls);n.href=href;return n;}
function button(text,fn,cls='secondary'){const n=el('button',text,cls);n.type='button';n.onclick=fn;return n;}

export async function renderReleaseHistory(host,{api,flowId,session,dateText,isCurrent=()=>true}){
  const endpoint='/flows/'+encodeURIComponent(flowId);
  const page=el('div',undefined,'tp-history');
  const head=el('header',undefined,'tp-heading'), top=el('div'), list=el('div'), status=el('p',undefined,'feedback');
  status.setAttribute('role','status');
  head.append(el('h2','发布记录'),link('返回资料库','#flows','secondary'));
  page.append(head,top,list,status);host.replaceChildren(page);
  let state,request=0;
  const current=()=>isCurrent() && host.contains(page);
  async function load(){
    const generation=++request;
    list.setAttribute('aria-busy','true');
    try{
      const result=await api(endpoint+'/releases');
      if(!current() || generation!==request)return false;
      state=result;draw();return true;
    }catch(error){
      if(current() && generation===request){
        state=undefined;list.replaceChildren(el('p',error.message,'tp-error'),button('重新读取',load));top.replaceChildren();
      }
      return false;
    }finally{if(current() && generation===request)list.removeAttribute('aria-busy');}
  }
  function draw(){
    const active=state.items.find(r=>r.id===state.activeReleaseId);
    const summary=el('div',undefined,'tp-summary');
    summary.append(el('strong',state.title||'未命名排障流'),el('div',
      [state.disabled?'已禁用':active?'已发布':'暂无活动版本',active?'当前活动版本　版本 '+active.version:null,
       active?.seriesCodes?.length?'系列　'+active.seriesCodes.join('、'):null].filter(Boolean).join('　　　'),'tp-meta'));
    top.replaceChildren(summary);
    const title=el('h3','版本历史');
    if(!state.items.length){list.replaceChildren(title,el('p','暂无发布记录。','tp-note'));return;}
    const wrap=el('div',undefined,'tp-table-scroll'),table=el('table',undefined,'tp-release-table');wrap.append(table);
    const header=table.createTHead().insertRow();
    ['发布版本','活动状态','发布方式','发布时间','提交人','操作'].forEach(label=>{const th=el('th',label);th.scope='col';header.append(th);});
    const tbody=table.createTBody();
    for(const release of state.items){
      const active=release.id===state.activeReleaseId;
      const tr=tbody.insertRow();
      tr.insertCell().textContent='版本 '+release.version;
      tr.insertCell().append(el('span',release.withdrawnAt?'已撤回':active?'当前使用':'历史版本','tp-tag '+(active?'tp-good':'')));
      tr.insertCell().textContent=release.publicationMode==='direct'?'直接发布':'技术审核发布';
      tr.insertCell().textContent=dateText(release.createdAt);
      tr.insertCell().textContent=release.submittedBy||'—';
      const actions=el('div',undefined,'action-row');
      actions.append(link('查看详情','#review/'+encodeURIComponent(release.reviewId)));
      if(session.canManage && !release.withdrawnAt && !active)
        actions.append(button('回滚',event=>open(release,event.currentTarget),'row-link'));
      tr.insertCell().append(actions);
    }
    list.replaceChildren(title,wrap);
  }
  function open(target,opener){
    const observed=state, active=observed.items.find(r=>r.id===observed.activeReleaseId);
    const dialog=el('dialog',undefined,'tp-drawer');
    dialog.setAttribute('aria-label','回滚发布版本');
    const form=el('form'),header=el('header',undefined,'tp-card-head'),body=el('div',undefined,'tp-drawer-body');
    let sending=false;
    const close=()=>{if(!sending)dialog.close();};
    const closeButton=button('×',close,'tp-close');closeButton.setAttribute('aria-label','关闭');
    header.append(el('h2','回滚发布版本'),closeButton);
    const alert=el('div',undefined,'tp-alert');
    alert.append(el('strong','活动版本将切换至版本 '+target.version),el('p',observed.disabled?'流程仍为禁用状态，网站入口保持关闭。':'站点同步完成后，新进入网站的用户将使用目标版本。'));
    const dl=el('dl',undefined,'tp-properties');
    for(const [label,value] of [['排障流',observed.title],['适用系列',target.seriesCodes?.join('、')||'未指定'],['当前活动版本',active?'版本 '+active.version+' · '+dateText(active.createdAt):'暂无'],['回滚目标','版本 '+target.version+' · '+dateText(target.createdAt)]]){
      dl.append(el('dt',label),el('dd',value));
    }
    const reason=el('textarea');reason.required=true;reason.maxLength=2000;reason.rows=4;reason.name='reason';reason.placeholder='说明本次回滚的原因';
    const label=el('label',undefined,'tp-reason');label.append(el('strong','回滚原因（必填）'),reason);
    body.append(alert,el('h3','版本信息'),dl,label,el('p','原因将随操作者及操作时间记录。','tp-note'));
    const feedback=el('p',undefined,'feedback');feedback.setAttribute('role','status');body.append(feedback);
    const foot=el('footer',undefined,'action-row tp-drawer-footer'),confirm=el('button','确认回滚','primary');
    confirm.type='submit';foot.append(button('取消',close),confirm);
    form.append(header,body,foot);dialog.append(form);page.append(dialog);
    dialog.addEventListener('cancel',e=>{if(sending)e.preventDefault();});
    dialog.addEventListener('close',()=>{dialog.remove();if(opener.isConnected)opener.focus();},{once:true});
    reason.oninput=()=>reason.setCustomValidity('');
    form.onsubmit=async e=>{
      e.preventDefault();
      if(sending || !current())return;
      if(!reason.value.trim()){reason.setCustomValidity('请填写回滚原因');reason.reportValidity();return;}
      sending=true;form.inert=true;feedback.textContent='正在切换活动版本…';
      try{
        await api(endpoint+'/rollback','POST',{releaseId:target.id,expectedActiveId:observed.activeReleaseId,epoch:observed.epoch,reason:reason.value.trim()});
        dialog.close();
        if(!current())return;
        status.textContent='活动版本已切换至版本 '+target.version+'，可打开该版本的发布结果核对网站同步状态。';
        await load();
      }catch(error){
        if(!current())return;
        if(error.status===409 || error.status===404){
          dialog.close();status.textContent=error.message+'。请重新选择目标版本。';await load();
        } else {feedback.classList.add('error');feedback.textContent=error.message;}
      }finally{sending=false;form.inert=false;}
    };
    dialog.showModal();reason.focus();
  }
  list.append(el('p','正在读取发布记录…','tp-note'));
  await load();
}
