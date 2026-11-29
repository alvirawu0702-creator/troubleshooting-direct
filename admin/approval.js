export function approvalForm(api, status, session) {
  const field = id => document.getElementById('approval-'+id);
  const selected = new Map();
  const results = new Map();
  let version, cursor, searchRequest=0, timer;

  function people(list, people, picked) {
    list.replaceChildren();
    for (const person of people.values()) {
      const row=document.createElement('li'), label=document.createElement('span'), action=document.createElement('button');
      label.textContent=person.name;
      const sameName=[...people.values()].some(other=>other.id!==person.id && other.name===person.name);
      if (person.department || sameName) {
        const department=document.createElement('small');
        department.textContent=person.department || '账号尾号 '+person.id.slice(-8);label.append(department);
      }
      action.type='button';action.className='text-button';
      action.textContent=picked ? '移除' : selected.has(person.id) ? '已添加' : '添加';
      action.disabled=!picked && selected.has(person.id);
      action.setAttribute('aria-label',action.textContent+' '+person.name);
      action.onclick=()=>{
        if (picked) selected.delete(person.id);
        else selected.set(person.id,person);
        draw();
        field('search').focus({preventScroll:true});
      };
      row.append(label,action);list.append(row);
    }
  }
  function draw() {
    people(field('results'),results,false);
    people(field('selected'),selected,true);
    field('empty').hidden=selected.size>0;
    field('save').disabled=selected.size===0;
  }
  function resetSearch() {
    clearTimeout(timer);
    searchRequest++;cursor=null;results.clear();
    status('approval-search-status','');
    field('more').hidden=true;field('authorize').hidden=true;
  }
  async function search(more=false) {
    clearTimeout(timer);
    const query=field('search').value.trim();
    if (!more) resetSearch();
    const request=++searchRequest;
    const params=new URLSearchParams({q:query});
    if (more && cursor) params.set('pageToken',cursor);
    field('more').hidden=true;
    people(field('results'),results,false);
    if (!query) return;
    status('approval-search-status','正在搜索飞书通讯录…');
    try {
      const page=await api('/settings/approval/people?'+params);
      if (request!==searchRequest) return;
      for (const person of page.items) results.set(person.id,person);
      cursor=page.pageToken;field('more').hidden=!cursor;
      status('approval-search-status',results.size ? '已找到 '+results.size+' 位成员' : '没有找到匹配的成员，请核对姓名或通讯录可见范围。');
      people(field('results'),results,false);
    } catch (error) {
      if (request!==searchRequest) return;
      status('approval-search-status',error.message,true);
      field('authorize').hidden=![403,428].includes(error.status);
      field('more').hidden=!cursor;
    }
  }
  const input=field('search');
  function schedule() {
    resetSearch();people(field('results'),results,false);
    if (input.value.trim()) timer=setTimeout(search,350);
  }
  input.addEventListener('input',event=>{if (!event.isComposing) schedule();});
  input.addEventListener('compositionend',schedule);
  input.onkeydown=event=>{
    if (event.key==='Enter' && !event.isComposing) {event.preventDefault();void search();}
  };
  field('search-button').onclick=()=>search();
  field('more').onclick=()=>search(true);
  function load(config) {
    selected.clear();resetSearch();input.value='';
    const passwordSession=session?.loginMethod==='password';
    input.disabled=passwordSession;
    field('search-button').disabled=passwordSession;
    if(passwordSession) {
      status('approval-search-status','使用飞书管理员账号登录后，可搜索组织成员。');
      if(session.loginUrl) {
        field('authorize').href=session.loginUrl;
        field('authorize').textContent='使用飞书登录';
        field('authorize').hidden=false;
      }
    }
    if (config.connection) {
      const {linked,sharedPreview,cardCredentials,siteState}=config.connection;
      const hints=[];
      if (!linked) hints.push('请连接企业飞书后搜索审批人。');
      else {
        if (!sharedPreview) hints.push('当前地址仅限本机预览。团队使用需要飞书和审批人都能访问的 HTTPS 后台地址。');
        if (!cardCredentials) hints.push('要在飞书卡片中直接审批，请配置卡片回调凭证并订阅回调。');
      }
      if (siteState==='unconfigured') hints.push('工作台尚未连接网站发布服务。');
      if (siteState==='retrying') hints.push('网站同步暂未成功，工作台正在重试。');
      const box=field('connection');box.hidden=!hints.length;
      box.querySelector('p').textContent=hints.join(' ');
      box.querySelector('a').hidden=linked && sharedPreview && cardCredentials;
    }
    for (const person of config.reviewers) selected.set(person.id,person);
    version=config.version;field('mode').value=config.mode;
    draw();
  }
  field('form').onsubmit=async event=>{
    event.preventDefault();
    const form=field('form');
    if (form.inert || !selected.size) return;
    form.inert=true;
    status('approval-status','正在保存审批流程…');
    try {
      const saved=await api('/settings/approval','POST',{mode:field('mode').value,reviewers:[...selected.keys()],expectedVersion:version});
      load(saved);
      status('approval-status','审批流程已保存，将用于下一次送审。');
    } catch (error) {
      status('approval-status',error.message,true);
      if (error.status===409) document.querySelector('[data-reload="approval"]').hidden=false;
    } finally {form.inert=false;}
  };
  return {load};
}
