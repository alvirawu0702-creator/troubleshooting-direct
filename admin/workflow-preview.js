export function previewWorkflow(host,graph,api) {
  const dialog=document.createElement('dialog');
  dialog.className='kb-modal workflow-preview';
  dialog.setAttribute('aria-labelledby','wf-preview-title');
  dialog.innerHTML=`<header><h2 id="wf-preview-title">试走编排</h2></header>
    <p class="hint">用一篇知识查看会经过哪些节点。本次试走仅计算路径，不调用模型。</p>
    <form>
      <label>搜索知识<input name="query" type="search" maxlength="200" placeholder="输入知识标题或 ID"></label>
      <label>试走知识<select required name="article"></select></label>
      <p class="feedback" role="status"></p>
      <div data-result hidden><h3>预计执行路径</h3><ol></ol><details><summary>命中的生成指令</summary><ul></ul></details></div>
      <footer><button class="secondary" type="button" data-close>关闭</button><button class="primary" type="submit" disabled>查看路径</button></footer>
    </form>`;
  host.append(dialog);
  const form=dialog.querySelector('form'),query=form.elements.query,select=form.elements.article;
  const submit=form.querySelector('[type=submit]'),status=form.querySelector('[role=status]'),result=form.querySelector('[data-result]');
  let articles=[],lookup=0,run=0,timer;
  const lifetime=new AbortController();
  function clearResult() {
    run++;
    result.hidden=true;
    result.querySelector('details').open=false;
    status.textContent='';
  }
  async function list(seq) {
    try {
      const params=new URLSearchParams({q:query.value.trim(),status:'enabled',page:'1',pageSize:'30'});
      const response=await api('/knowledge?'+params,'GET',undefined,lifetime.signal);
      if(seq!==lookup||!dialog.open)return;
      articles=response.items;
      select.replaceChildren(...articles.map(a=>new Option(a.title+' · V'+a.revision,a.id)));
      if(!articles.length)select.add(new Option('暂无匹配的知识',''));
      select.disabled=!articles.length;
      submit.disabled=!articles.length;
      status.textContent=response.total>articles.length?'当前显示前 30 篇，可输入标题或 ID 缩小范围。':'';
    } catch(error) {if(seq===lookup&&dialog.open)status.textContent=error.message;}
  }
  function search(delay) {
    clearResult();clearTimeout(timer);
    select.disabled=true;submit.disabled=true;select.replaceChildren();
    status.textContent='正在读取知识…';
    const seq=++lookup;
    timer=setTimeout(()=>list(seq),delay);
  }
  query.oninput=()=>search(150);
  select.onchange=()=>{clearResult();submit.disabled=!select.value;};
  form.onsubmit=async event=>{
    event.preventDefault();
    const article=articles.find(a=>a.id===select.value);
    if(!article||submit.disabled)return;
    clearResult();
    const seq=run;
    submit.disabled=true;status.textContent='正在计算路径…';
    try {
      const data=await api('/workflow/preview','POST',{knowledgeId:article.id,revision:article.revision,graph},lifetime.signal);
      if(seq!==run||!dialog.open)return;
      const item=text=>{const li=document.createElement('li');li.textContent=text;return li;};
      result.querySelector('ol').replaceChildren(...data.path.map(n=>item(n.label+(n.port==='true'?' · 条件成立':n.port==='false'?' · 条件不成立':''))));
      result.querySelector('ul').replaceChildren(...data.instructions.map(item));
      result.querySelector('details').hidden=!data.instructions.length;
      result.hidden=false;status.textContent='已计算 '+data.path.length+' 个节点。';
    }catch(error){if(seq===run&&dialog.open)status.textContent=error.message;}
    finally{if(seq===run&&dialog.open)submit.disabled=false;}
  };
  form.querySelector('[data-close]').onclick=()=>dialog.close();
  dialog.addEventListener('close',()=>{clearTimeout(timer);lifetime.abort();dialog.remove();},{once:true});
  dialog.showModal();search(0);
  return dialog;
}
