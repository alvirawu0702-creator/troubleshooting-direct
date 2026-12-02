import {renderEditor} from './editor.js';
import {renderSubmission,renderReview,renderInbox} from './review.js';
import {serviceState} from './service-links.js';

const byId = id => document.getElementById(id);
const form = byId('source-form');
const key = () => crypto.randomUUID();
const endpoint = '/admin/api';
const views = ['draft-preview-view','release-view','analytics-view','knowledge-view','library','composer','generation','draft-view','settings','workflow','access','review-view','review-inbox'];
const platformName = '自助排障平台';
const routeNames = {'draft-preview-view':'排障流预览','release-view':'发布记录','analytics-view':'排障路径分析','knowledge-view':'知识目录',library:'排障流资料库',composer:'生成排障流',generation:'生成进度','draft-view':'编辑草稿',settings:'系统设置',workflow:'排障流生成编排',access:'登录','review-view':'技术审核','review-inbox':'我的审核'};
let disposeReview, disposeDraftPreview;
let analyticsDashboard;
let workflowEditor;
let workflowPreview;
const roleNames = {admin:'管理员',editor:'编辑者',reviewer:'审核员',publisher:'发布员',member:'成员'};
let session, imported, activeDraft, editor, feishu;
let sourcesRequest=0, sourceSearchTimer, autoTitle='';
let importKey = key(), generateKey = key(), busy = false, savingDraft = false;
let page = 1, searchTimer, listRequest = 0, routeRequest = 0, appliedHash, composeFlow, currentView;
let versionRequest = 0;
let knowledgeModule, filteredKnowledgeId='';
const knowledgeNames=typeof BroadcastChannel==='function'?new BroadcastChannel('workbench-knowledge-titles'):null;
let nameRequest=0;
if(knowledgeNames)knowledgeNames.onmessage=async({data:knowledgeId})=>{
  if(!session?.authenticated || typeof knowledgeId!=='string')return;
  if(currentView==='draft-view' && activeDraft?.titleKnowledgeId!==knowledgeId)return;
  const request=++nameRequest;
  if(currentView==='library')return refreshLibrary();
  if(currentView==='review-inbox')return route();
  try {
    if(currentView==='draft-view' && activeDraft && editor) {
      const target=editor;
      const saved=await api('/drafts/'+encodeURIComponent(activeDraft.id));
      if(target===editor && request===nameRequest)target.updateKnowledgeTitle(saved.graph.title);
    } else if(currentView==='review-view') {
      const heading=byId('review-article-title');
      if(!heading)return;
      const saved=await api('/reviews/'+location.hash.split('/')[1]+'/status');
      if(heading.isConnected && request===nameRequest && saved.title)heading.textContent=saved.title;
    }
  } catch { /* The next navigation reads the latest saved name. */ }
};
async function knowledgeWorkbench() {
  if (!knowledgeModule) {
    const {createKnowledgeModule}=await import('./knowledge.js');
    knowledgeModule??=createKnowledgeModule({root:byId('knowledge-view'),api,session:()=>session,rememberGeneration,
      onRename:id=>knowledgeNames?.postMessage(id)});
  }
  return knowledgeModule;
}
let composeEntry;
let recentGeneration, generationPoll, generationClock;
const sample = [
  '适用范围：模拟车型 A',
  '步骤 1：核对仪表记录',
  '测试记录中是否显示报警码？',
  '是 → 转到步骤 2',
  '否 → 转售后',
  '无法确认 → 转售后',
  '步骤 2：核对故障编号',
  '测试记录中是否能读出完整编号？',
  '能读出 → 提交工单',
  '无法确认 → 查找门店'
].join('\n');

function say(id, text = '', error = false) {
  const element = byId(id);
  element.textContent = text;
  element.classList.toggle('error', error);
}
function node(tag, text, className) {
  const element = document.createElement(tag);
  if (text !== undefined) element.textContent = text;
  if (className) element.className = className;
  return element;
}
function icon(name) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg','svg');
  svg.classList.add('ico');
  svg.setAttribute('aria-hidden','true');
  const use = document.createElementNS(svg.namespaceURI,'use');
  use.setAttribute('href','#i-'+name);
  svg.append(use);
  return svg;
}
function anchor(label, hash, className) {
  const link = node('a', label, className);
  link.href = hash;
  return link;
}
function accountRow(name,value) {
  const row = node('div',undefined,'account-line');
  row.append(node('span',name),node('strong',value));
  return row;
}
async function api(path, method = 'GET', body, signal) {
  const options = {method,cache:'no-store',credentials:'same-origin',signal};
  if (body !== undefined) {
    options.headers = {'Content-Type':'application/json','X-CSRF-Token':session?.csrf || ''};
    options.body = JSON.stringify(body);
  }
  let response;
  try {response = await fetch(endpoint+path,options);}
  catch {throw new Error('无法连接平台，请检查本地服务或网络后重试。');}
  const result = await response.json().catch(()=>({}));
  if (!response.ok) {
    if (response.status === 401 && session?.authenticated && path !== '/auth/password') {
      session.authenticated = false;
      session.canEdit = false;
      session.canManage = false;
      session.loginMethod = null;
      session.roles = [];
      session.csrf = null;
      byId('account-dialog').close();
      byId('account-form').reset();
      renderIdentity();
      display('access');
    }
    const error = new Error(result.error || '请求未完成（'+response.status+'）。');
    error.status = response.status;
    error.details = result.details;
    throw error;
  }
  return result;
}
async function working(fn,statusId) {
  if (busy) return;
  busy = true;
  const section = byId(currentView || 'access');
  section.inert = true;
  section.setAttribute('aria-busy','true');
  try {await fn();}
  catch (error) {say(statusId,error.message,true);}
  finally {
    busy = false;
    section.inert = false;
    section.removeAttribute('aria-busy');
  }
}
function kind() {return form.elements.kind.value;}
function invalidate() {
  imported = undefined;
  importKey = key();
  generateKey=key();
  byId('import-warnings').hidden = true;
  say('status');
  modeChanged();
}
function kindChanged() {
  const doc = kind() === 'docx', html = kind() === 'html', saved = kind() === 'saved';
  byId('text-input').hidden = doc || saved;
  byId('file-input').hidden = !doc;
  byId('saved-input').hidden = !saved;
  byId('saved-source').required = saved;
  byId('title-field').hidden = saved;
  byId('title').required = !saved;
  byId('content').required = !doc && !saved;
  byId('word').required = doc;
  byId('content-label').textContent = html ? 'HTML 原文' : '原文内容';
  byId('content').placeholder = html ? '粘贴包含段落、步骤和判断条件的 HTML。' : '粘贴检查步骤、判断条件和对应去向。每段或每个步骤单独成行。';
  invalidate();
}
function modeChanged() {
  const aiOption = byId('ai-option');
  aiOption.disabled = !session?.canManage;
  aiOption.textContent = aiOption.disabled ? '智谱 GLM 生成（需管理员）' : '智谱 GLM 生成';
  if (aiOption.disabled) byId('method').value = 'local';
  const ai = byId('method').value === 'ai';
  byId('generate').textContent = ai ? '使用全文生成' : '用本地规则生成';
  byId('configure-glm').hidden = !ai || !!session?.ai?.available;
  byId('method-hint').textContent = !ai ? (session?.canManage ? '在本机提取步骤、分支与原文依据。' : '当前账号可使用本地规则。智谱 GLM 生成需要管理员权限。')
    : session?.ai?.available ? '点击「使用全文生成」后，将整篇公开资料的文字发送给 '+session.ai.model+'，由模型判断步骤与分支。' : '先配置智谱 API Key，即可使用全文生成。';
}
function showModelStatus() {
  const model = session.ai || {};
  byId('model-state').textContent = model.available ? '已配置密钥' : '尚未配置 API Key';
  byId('model-state').dataset.connected = String(!!model.available);
  byId('model').value = model.model || 'glm-4.7-flash';
  byId('settings-version').textContent = model.settingsVersion || '—';
  byId('api-key').required = !model.available;
  byId('api-key').placeholder = model.available ? '已保存，输入新密钥可替换' : '输入智谱开放平台密钥';
  byId('key-hint').textContent = model.available ? '留空将继续使用已保存的密钥。' : '用于调用智谱 GLM 生成排障流草稿。';
  byId('clear-key').hidden = !model.available;
  modeChanged();
}
function warningList(warnings) {
  const box = byId('import-warnings');
  box.hidden = !warnings?.length;
  box.textContent = warnings?.length ? '原文导入提示：'+warnings.join('；') : '';
}
async function getSource() {
  if (imported) return imported;
  say('status','正在导入并解析原文…');
  if (kind()==='saved') {
    const id=byId('saved-source').value;
    if(!id) throw new Error('请选择已导入的文档。');
    imported=await api('/imports/'+encodeURIComponent(id)+'/prepare','POST',{});
    warningList(imported.warnings);
    return imported;
  }
  const values = {kind:kind(),title:byId('title').value.trim(),requestKey:importKey};
  if (!values.title) throw new Error('请填写流程名称。');
  if (values.kind === 'docx') {
    const file = byId('word').files[0];
    if(!file || !file.name.toLowerCase().endsWith('.docx')) throw new Error('请选择 .docx 格式的 Word 文档。');
    if (file.size > 10*1024*1024) throw new Error('Word 文档超过 10 MB，请缩小文件后重试。');
    const dataUrl = await new Promise((resolve,reject)=>{
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = () => reject(new Error('读取 Word 文件失败。'));
      reader.readAsDataURL(file);
    });
    values.contentBase64 = dataUrl.slice(dataUrl.indexOf(',')+1);
    values.filename = file.name;
  } else {
    values.content = byId('content').value;
    if (!values.content.trim()) throw new Error('请粘贴原文后再生成。');
  }
  imported = await api('/imports','POST',values);
  warningList(imported.warnings);
  return imported;
}

async function listSources(search='', preferred) {
  const request=++sourcesRequest;
  const rows=await api('/imports?q='+encodeURIComponent(search));
  if (request!==sourcesRequest) return;
  const select=byId('saved-source');
  const empty=node('option',rows.length || preferred ? '请选择文档' : '没有匹配的已导入文档');
  empty.value='';
  if (preferred && !rows.some(row=>row.id===preferred.id)) rows.unshift(preferred);
  select.replaceChildren(empty);
  for (const row of rows){
    const label=row.filename && row.kind==='docx' && row.filename!==row.title ? row.title+' · '+row.filename : row.title;
    const option=node('option',label);
    option.value=row.id;
    select.append(option);
  }
  if (preferred) select.value=preferred.id;
}
async function prepareSource() {
  const source=await getSource();
  const count=source.blocks.filter(block=>!['image','video'].includes(block.kind) && block.text?.trim()).length;
  if (!count && byId('method').value==='ai') throw new Error('文档中没有可供 GLM 处理的文字，请选择包含正文的文档。');
  say('status','文档已解析。');
}
byId('example').addEventListener('click',()=>{
  if ((byId('content').value.trim() || byId('word').files.length) && !window.confirm('用示例替换当前原文？')) return;
  form.elements.kind.value='text';
  byId('word').value='';
  if (!byId('title').value.trim()) byId('title').value='仪表报警记录核对（示例）';
  byId('content').value=sample;
  byId('method').value='local';
  kindChanged();
  say('status','示例已填入，可以生成草稿。');
});
form.addEventListener('change',e=>{
  if(e.target.name==='kind'){
    kindChanged();
    if(kind()==='saved') working(()=>listSources(byId('source-search').value),'status');
  }
  if(e.target.id==='word'){
    const file=e.target.files[0];
    const name=byId('title');
    if(file && (!name.value.trim() || name.value===autoTitle)){
      autoTitle=file.name.replace(/\.docx$/iu,'').slice(0,200);name.value=autoTitle;
    }
    invalidate();
    if(file) working(prepareSource,'status');
  }
  if(e.target.id==='saved-source'){
    invalidate();
    if(e.target.value) working(prepareSource,'status');
  }
  if(e.target.id==='method'){
    generateKey=key();modeChanged();say('status');
  }
});
byId('source-search').oninput=()=>{
  clearTimeout(sourceSearchTimer);
  ++sourcesRequest;
  byId('saved-source').value='';
  invalidate();
  sourceSearchTimer=setTimeout(()=>{
    listSources(byId('source-search').value).catch(error=>say('status',error.message,true));
  },180);
};
form.addEventListener('input',e=>{
  if(['content','title'].includes(e.target.id))invalidate();
});


function dateText(value) {
  if (!value) return '—';
  const date = new Date(typeof value === 'number' && value < 100000000000 ? value*1000 : value);
  if (Number.isNaN(date.getTime())) return String(value);
  return new Intl.DateTimeFormat('zh-CN',{year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hour12:false}).format(date);
}
function methodName(value) {
  return ({local:'本地规则',ai:'AI 生成',manual:'手工编辑',legacy:'历史草稿',glm:'GLM 生成',rebuild:'按新版规则另存','edit-published':'发布后编辑'})[value] || value || '—';
}
async function showWorkflow(request) {
  const content = byId('workflow-content');
  byId('retry-workflow').hidden = true;
  say('workflow-state','正在读取生成编排…');
  try {
    const [data, {renderWorkflowCanvas}, {previewWorkflow}] = await Promise.all([api('/workflow'), import('./workflow-canvas.js'), import('./workflow-preview.js')]);
    if (request !== routeRequest || currentView !== 'workflow') return;
    content.hidden = false;
    workflowEditor = renderWorkflowCanvas(content,data,{api,canManage:session.canManage,dateText,
      onPreview:graph=>{workflowPreview=previewWorkflow(byId('workflow'),graph,api);}});
    say('workflow-state');
  } catch (error) {
    if (request !== routeRequest || currentView !== 'workflow') return;
    content.hidden = true;
    say('workflow-state',error.message,true);
    byId('retry-workflow').hidden = false;
  }
}
function flowVisibilityAction(flow) {
  const disable = !flow.disabled;
  const label = disable ? '禁用' : flow.activeReleaseId ? '恢复发布' : '启用';
  const action = node('button',label,'text-button');
  action.type='button';
  action.setAttribute('aria-label',label+'「'+flow.title+'」');
  action.onclick=()=>{
    const effect = disable ? '网站同步后，车主将无法从目录或旧链接访问这篇流程。草稿和审核记录会保留。'
      : flow.activeReleaseId ? '网站同步后将重新展示当前发布版本。' : '启用后，编辑者可选择直接发布或技术审核发布。';
    if(!window.confirm(label+'「'+flow.title+'」？\n'+effect)) return;
    working(async()=>{
      try {
        await api('/flows/'+encodeURIComponent(flow.id)+'/visibility','PATCH',{
          disabled:disable,expectedRevision:flow.visibilityRevision,expectedActiveId:flow.activeReleaseId
        });
      } catch(error) {
        if(error.status===409) await refreshLibrary();
        throw error;
      }
      await refreshLibrary();
      say('global-status',disable ? '已禁用。网站将在下一次成功同步后隐藏该流程。'
        : flow.activeReleaseId ? '已恢复发布。网站将在下一次成功同步后展示当前发布版本。' : '已启用，可继续编辑和发布。');
    },'global-status');
  };
  return action;
}
const publicationLabels = new Map(Array.from(byId('publication-filter').options,option=>[option.value,option.label]));
function renderList(result) {
  const list = byId('library-list');
  const {items,total,pageSize} = result;
  const pages = Math.max(1,Math.ceil(total/pageSize));
  byId('pagination').hidden = false;
  say('page-info','第 '+page+' / '+pages+' 页，共 '+total+' 条');
  byId('prev').disabled = page <= 1;
  byId('next').disabled = page >= pages;
  if (!items.length) {
    const empty = node('div',undefined,'empty');
    const symbol = node('span',undefined,'file-icon');
    const searching = Boolean(byId('search').value.trim() || byId('series-filter').value || byId('publication-filter').value);
    symbol.append(icon(searching ? 'search' : 'flow'));
    empty.append(symbol,node('h3',searching ? '没有匹配的排障流' : '还没有排障流'),
      node('p',searching ? '可调整搜索词或筛选条件后再试。' : '可从已保存的知识创建排障流。'));
    if (!searching) empty.append(anchor('前往知识目录',session.knowledgeModule?'#knowledge':'#import','row-link action-end'));
    list.replaceChildren(empty);
    return;
  }
  const table = node('table',undefined,'flow-table');
  table.setAttribute('aria-label','排障流列表');
  const header = table.createTHead().insertRow();
  for (const label of ['流程名称','生成方式','版本','发布状态','最近更新','操作']) {
    const th = node('th',label);
    th.scope = 'col';
    header.append(th);
  }
  const tbody = table.createTBody();
  for (const flow of items) {
    const row = tbody.insertRow();
    const route = '#draft/'+encodeURIComponent(flow.draftId);
    const title = anchor('',route,'flow-title');
    const name = node('span',flow.title || '未命名排障流','flow-name');
    title.append(name);
    const nameCell=row.insertCell();
    nameCell.append(title);
    const metadata=[(flow.seriesCodes||[]).join('、'),({zh:'简体中文',en:'English'})[flow.language]||flow.language];
    if(flow.state==='editing' && flow.editBaseReleaseId) metadata.push(flow.editBaseCurrent===false?'更新草稿已过期':'有更新草稿');
    if(metadata.some(Boolean))nameCell.append(node('small',metadata.filter(Boolean).join(' · '),'flow-metadata'));
    row.insertCell().append(node('span',methodName(flow.method),'flow-method'));
    row.insertCell().textContent = (flow.versions || 1)+' 个版本';
    const hasVisibility = Number.isSafeInteger(flow.visibilityRevision);
    const editingUpdate=flow.state==='editing' && Boolean(flow.editBaseReleaseId);
    const staleUpdate=editingUpdate && flow.editBaseCurrent===false;
    let status=publicationLabels.get(flow.publicationStatus) || '—';
    row.insertCell().append(node('span',status,'pill status-'+(publicationLabels.has(flow.publicationStatus)?flow.publicationStatus:'unpublished')));
    row.insertCell().append(node('span',dateText(flow.updatedAt),'date-label'));
    const actions = node('div',undefined,'flow-row-actions');
    const extra = node('details',undefined,'row-more');
    const menuLabel=node('summary','更多');
    const menu=node('div',undefined,'row-menu');
    extra.append(menuLabel,menu);
    if(hasVisibility && session.canManage) menu.append(flowVisibilityAction(flow));
    if(flow.reviewId && (flow.state==='review' || flow.state==='approved')) actions.append(anchor('查看审核','#review/'+encodeURIComponent(flow.reviewId),'row-link'));
    if(flow.reviewId && flow.state==='published') menu.append(anchor('查看发布结果','#review/'+encodeURIComponent(flow.reviewId),'row-link'));
    const editableVersion=flow.state==='editing' && !staleUpdate;
    if(staleUpdate && flow.activePublishedDraftId) actions.append(anchor('打开当前发布版本','#draft/'+encodeURIComponent(flow.activePublishedDraftId),'row-link'));
    actions.append(anchor(staleUpdate?'查看过期草稿':editableVersion?'编辑草稿':'查看版本',route,'row-link'));
    if(!flow.disabled && editableVersion && session.canEdit) {
      menu.append(anchor(editingUpdate?'发布更新':'发布检查',route+'/submission','row-link'));
    }
    actions.append(anchor('发布记录','#releases/'+encodeURIComponent(flow.id),'row-link'));
    if(menu.childElementCount)actions.append(extra);
    row.insertCell().append(actions);
  }
  list.replaceChildren(table);
}
async function refreshLibrary() {
  const request = ++listRequest;
  const search = byId('search').value.trim();
  const params = new URLSearchParams({q:search,page:String(page),pageSize:byId('flow-page-size').value});
  if(filteredKnowledgeId) params.set('knowledgeId',filteredKnowledgeId);
  byId('clear-knowledge-flow-filter').hidden=!filteredKnowledgeId;
  byId('library-heading').textContent=filteredKnowledgeId?'关联排障流':'排障流资料库';
  const series=byId('series-filter').value;
  if(series) params.set('series',series);
  const status=byId('publication-filter').value;
  if(status) params.set('publicationStatus',status);
  byId('library-list').setAttribute('aria-busy','true');
  byId('prev').disabled = true;
  byId('next').disabled = true;
  try {
    const result = await api('/flows?'+params);
    if (request !== listRequest) return;
    const lastPage = Math.max(1,Math.ceil(result.total/result.pageSize));
    if (page > lastPage) {
      page = lastPage;
      if (result.total) return refreshLibrary();
    }
    renderList(result);
  } catch (error) {
    if (request !== listRequest) return;
    const empty = node('div',undefined,'empty');
    empty.append(node('h3','资料库暂时无法读取'),node('p',error.message));
    byId('library-list').replaceChildren(empty);
    byId('pagination').hidden = true;
  } finally {
    if (request === listRequest) byId('library-list').removeAttribute('aria-busy');
  }
}
function display(view) {
  clearTimeout(generationPoll);
  clearInterval(generationClock);
  if(currentView==='draft-preview-view'){disposeDraftPreview?.();disposeDraftPreview=undefined;}
  if (currentView === 'review-view') { disposeReview?.(); disposeReview = undefined; }
  if (currentView === 'workflow' && view !== currentView) {
    workflowPreview?.close();
    workflowPreview = undefined;
    workflowEditor?.dispose();
    workflowEditor = undefined;
    byId('workflow-content').replaceChildren();
    byId('workflow-content').hidden = true;
  }
  if (currentView === 'analytics-view' && view !== currentView) { analyticsDashboard?.dispose(); analyticsDashboard = undefined; }
  if (currentView === 'knowledge-view' && view !== currentView) knowledgeModule?.dispose();
  currentView = view;
  for (const id of views) byId(id).hidden = id !== view;
  byId('main-nav').hidden = view === 'access';
  byId('account-actions').hidden = view === 'access';
  if (view === 'access' && session.loginUrl) byId('access-login').href = session.loginUrl;
  for (const [id,selected] of [['nav-analytics',view==='analytics-view'],['nav-knowledge',view==='knowledge-view'],['nav-flows',['library','draft-view','draft-preview-view','release-view','composer','generation','workflow'].includes(view)],['nav-settings',view === 'settings'],['nav-reviews',['review-view','review-inbox'].includes(view)]]) {
    if (selected) byId(id).setAttribute('aria-current','page');
    else byId(id).removeAttribute('aria-current');
  }
  document.title = routeNames[view]+' · '+platformName;
}
function generationStorageKey() {
  return 'generation:'+JSON.stringify([session.mode,session.tenant,session.id]);
}
function rememberGeneration(task) {
  recentGeneration=task;
  try {
    if (task) sessionStorage.setItem(generationStorageKey(),JSON.stringify(task));
    else sessionStorage.removeItem(generationStorageKey());
  } catch { /* The task URL also works when session storage is unavailable. */ }
  const link=byId('resume-generation');
  link.hidden=!task;
  if (task) link.href='#generation/'+encodeURIComponent(task.requestKey);
}
function watchGeneration(requestKey,request) {
  const heading=byId('generation-heading'), status=byId('generation-status');
  const elapsed=byId('generation-elapsed'), action=byId('generation-action');
  const active=()=>currentView==='generation' && request===routeRequest && location.hash==='#generation/'+encodeURIComponent(requestKey);
  let startedAt;
  function message(title,detail,error=false) {
    if (heading.textContent!==title) heading.textContent=title;
    if (status.textContent!==detail) say('generation-status',detail,error);
  }
  function updateClock() {
    if (!Number.isFinite(startedAt)) return;
    const seconds=Math.max(0,Math.floor((Date.now()-startedAt)/1000));
    elapsed.textContent='已等待 '+Math.floor(seconds/60)+':'+String(seconds%60).padStart(2,'0');
    elapsed.hidden=false;
  }
  function stopClock() {
    clearInterval(generationClock);
    elapsed.hidden=true;
  }
  function showAction(label,hash) {
    action.textContent=label;
    action.href=hash;
    action.hidden=false;
  }
  function forget() {
    if (recentGeneration?.requestKey===requestKey) rememberGeneration(null);
  }
  function showFailure(detail,task) {
    stopClock();
    message('生成失败',detail,true);
    const back=task?.knowledgeId?'#knowledge/'+encodeURIComponent(task.knowledgeId):task?.flowId?'#new/'+encodeURIComponent(task.flowId)+(task.sourceId?'/'+encodeURIComponent(task.sourceId):''):
      task?.sourceId?'#import/'+encodeURIComponent(task.sourceId):'#import';
    showAction(task?.knowledgeId?'返回知识':'返回文档',back);
    generateKey=key();
    forget();
  }
  async function poll() {
    let task;
    try {
      task=await api('/generations/'+encodeURIComponent(requestKey),'GET',undefined,AbortSignal.timeout(10000));
    } catch (error) {
      if (!active()) return;
      if (error.status>=400 && error.status<500 && error.status!==429) {
        showFailure(error.message,recentGeneration?.requestKey===requestKey?recentGeneration:null);
        return;
      }
      message('正在重新连接平台','暂时无法读取任务状态，将自动重新查询。');
      generationPoll=setTimeout(poll,3000);
      return;
    }
    if (!active()) return;
    if (task.state==='running') {
      startedAt=Date.parse(task.startedAt);
      updateClock();
      message(task.method==='local'?'正在按本地规则生成排障流':'正在生成排障流','完成后会自动打开草稿编辑器。可以刷新此页查看进度。');
      generationPoll=setTimeout(poll,1800);
      return;
    }
    if (task.state==='failed') {showFailure(task.error || '生成未完成，请返回文档重试。',task);return;}
    if (task.state!=='succeeded' || !task.draftId) {showFailure('无法识别生成结果，请重新打开任务查看。',task);return;}
    stopClock();
    const hash='#draft/'+encodeURIComponent(task.draftId);
    showAction('打开草稿编辑器',hash);
    message('草稿已保存','正在打开编辑器…');
    try {
      const draft=await api('/drafts/'+encodeURIComponent(task.draftId),'GET',undefined,AbortSignal.timeout(12000));
      if (!active()) return;
      openDraft(draft);
      history.replaceState(null,'',hash);
      appliedHash=hash;
      forget();
      window.scrollTo(0,0);
      byId('main').focus({preventScroll:true});
    } catch (error) {
      if (active()) message('草稿已保存','编辑器暂未打开。'+error.message,true);
    }
  }
  action.hidden=true;
  elapsed.hidden=true;
  message('正在读取生成状态','正在连接平台…');
  generationClock=setInterval(updateClock,1000);
  void poll();
}
function configureDraftRebuild(draft) {
  const panel=byId('rebuild-panel');
  panel.open=false;
  panel.hidden=!(session.canEdit && session.businessRules && draft.canRebuild);
  if(panel.hidden)return;
  const apply=byId('rebuild-draft'),result=byId('rebuild-result');
  const storageKey='rebuild:'+JSON.stringify([session.tenant,session.id,draft.id]);
  let requestKey=key();
  try {requestKey=sessionStorage.getItem(storageKey) || requestKey;} catch {}
  result.replaceChildren();
  apply.disabled=false;
  async function rebuild() {
    if(apply.disabled)return;
    apply.disabled=true;
    result.textContent='正在按新版规则整理步骤…';
    try {sessionStorage.setItem(storageKey,requestKey);} catch {}
    try {
      const saved=await api('/drafts/'+encodeURIComponent(draft.id)+'/rebuild','POST',{requestKey});
      try {sessionStorage.removeItem(storageKey);} catch {}
      if(activeDraft?.id!==draft.id || apply.onclick!==rebuild)return;
      result.replaceChildren('已另存。',anchor('打开新草稿','#draft/'+encodeURIComponent(saved.id),'row-link'));
      if(byId('versions').open) void showVersions();
    } catch(error) {
      if(activeDraft?.id!==draft.id || apply.onclick!==rebuild)return;
      result.textContent=error.message;
      apply.disabled=false;
    }
  }
  apply.onclick=rebuild;
}
function openDraft(draft,submission=false) {
  editor?.destroy?.();
  if(draft.canRebuild===undefined && activeDraft?.id===draft.id) draft.canRebuild=activeDraft.canRebuild;
  activeDraft = draft;
  configureDraftRebuild(draft);
  const container = byId('editor');
  editor = renderEditor(container,draft,async graph=>{
    savingDraft = true;
    try {
      const saved=await api('/drafts/'+encodeURIComponent(draft.id),'PATCH',{graph,revision:activeDraft.revision});
      saved.canRebuild=activeDraft.canRebuild;
      activeDraft = saved;
      return saved;
    } finally {savingDraft = false;}
  },{canEdit:session?.canEdit===true,businessRules:session?.businessRules===true,stepButtons:session?.stepButtons===true,stepBodies:session?.stepBodies===true,
    serviceDestinations:session?.serviceDestinations===true,seriesCatalog:session?.seriesCatalog,api,
    onOpenPreview:saved=>{location.hash='#preview/'+encodeURIComponent(saved.id)+'/'+saved.revision;},
    onOpenPublish:saved=>{location.hash='#draft/'+encodeURIComponent(saved.id)+'/submission';}});
  byId('draft-view').classList.toggle('publication-page',submission);
  const publication=byId('draft-review');
  publication.replaceChildren();
  publication.hidden=!submission && !draft.reviewId;
  if(submission)renderSubmission(publication, {api,draft,session,reviewFields:editor.reviewFields,getDraft:()=>activeDraft,saveChanges:()=>editor.saveChanges(),
    lock:locked=>{busy=locked;container.inert=locked;editor.reviewFields.inert=locked;}});
  else if(draft.reviewId){
    publication.classList.remove('tp-publication');
    publication.append(anchor(draft.state==='published'?'查看发布结果':'查看最近一次审批','#review/'+encodeURIComponent(draft.reviewId),'row-link action-end'));
  }
  byId('versions').open = false;
  byId('versions').hidden = submission || !draft.flow_id;
  byId('version-list').replaceChildren();
  display('draft-view');
}
async function showVersions() {
  if (!byId('versions').open || !activeDraft?.flow_id) return;
  const id = activeDraft.flow_id;
  const request = ++versionRequest;
  say('version-list','正在读取版本记录…');
  try {
    const rows = await api('/flows/'+encodeURIComponent(id)+'/versions');
    if (request !== versionRequest || activeDraft?.flow_id !== id) return;
    const list = document.createDocumentFragment();
    for (const item of rows) {
      const row = node('div',undefined,'version-row');
      const title = node('span','版本 '+item.version);
      const publication=item.state==='published'?(item.publicationMode==='direct'?'直接发布':'技术审核发布'):'';
      title.append(node('small',[methodName(item.method),publication,dateText(item.createdAt)].filter(Boolean).join(' · ')));
      const status = item.draftId === activeDraft.id ? node('small','当前打开') : anchor('打开版本','#draft/'+encodeURIComponent(item.draftId),'row-link');
      row.append(title,status);
      list.append(row);
    }
    byId('version-list').replaceChildren(list);
  } catch (error) {
    if (request === versionRequest && activeDraft?.flow_id === id) say('version-list',error.message,true);
  }
}
function usingFeishu() {
  return session.authenticated && (session.loginMethod || session.mode) === 'feishu';
}
function selectLoginTab(name) {
  for (const method of ['feishu','password']) {
    const active = method === name;
    const tab = byId('login-tab-'+method);
    tab.setAttribute('aria-selected',String(active));
    tab.tabIndex = active ? 0 : -1;
    byId('login-panel-'+method).hidden = !active;
  }
  if (name==='feishu') {
    byId('login-password').value='';
    say('password-login-status');
  }
}
for (const name of ['feishu','password']) {
  const tab=byId('login-tab-'+name);
  tab.onclick=()=>selectLoginTab(name);
  tab.onkeydown=event=>{
    const next={Home:'feishu',End:'password',ArrowLeft:name==='feishu'?'password':'feishu',ArrowRight:name==='feishu'?'password':'feishu'}[event.key];
    if(!next)return;
    event.preventDefault();selectLoginTab(next);byId('login-tab-'+next).focus();
  };
}
byId('password-login-form').addEventListener('submit',async event=>{
  event.preventDefault();
  const form=event.currentTarget;
  const button=form.querySelector('button[type=submit]');
  if(button.disabled)return;
  button.disabled=true;form.setAttribute('aria-busy','true');
  say('password-login-status','正在登录…');
  try {
    await api('/auth/password','POST',{username:byId('login-username').value.trim(),password:byId('login-password').value});
    byId('login-password').value='';
    window.location.reload();
  } catch(error) {
    say('password-login-status',error.message,true);
    byId('login-password').focus();
  } finally {
    form.removeAttribute('aria-busy');button.disabled=false;
  }
});
function renderIdentity() {
  const linked = usingFeishu();
  const signedIn = session.authenticated;
  const person = session.displayName || session.id || '';
  const label = signedIn ? person : '未登录';
  if (session.organizationName) say('login-organization',session.organizationName);
  say('identity-label',label);
  if (session.canManage) byId('identity').href = linked ? '#settings/feishu' : '#settings/accounts';
  else byId('identity').removeAttribute('href');
  byId('identity').title = label;
  byId('nav-analytics').hidden = !(session.canEdit || session.canManage);
  byId('nav-settings').hidden = !session.canManage;
  byId('nav-knowledge').hidden = !session.knowledgeModule || !(session.canEdit || session.canManage);
  byId('tab-knowledge-api').hidden = !session.knowledgeModule;
  byId('nav-reviews').hidden = !linked || !session.roles?.some(r=>['reviewer','admin'].includes(r));
  byId('nav-flows').hidden = signedIn && !session.canEdit && !session.canManage;
  byId('login-methods').hidden = signedIn;
  selectLoginTab('feishu');
  byId('access-login').hidden = !session.loginUrl || signedIn;
  byId('access-login').href = session.loginUrl || '/admin/auth/login';
  byId('access-logout').hidden = !signedIn;
  byId('logout').hidden = !linked;
  byId('feishu-login').hidden = !session.loginUrl || linked;
  byId('feishu-login').href = session.loginUrl || '/admin/auth/login';
  byId('member-settings').hidden = !linked || !session.canManage;
  byId('header-logout').hidden = !signedIn;
  say('access-heading',signedIn ? '当前账号没有编辑权限' : '登录'+platformName);
  say('access-message',signedIn ? '请联系管理员分配平台权限。' : session.loginUrl ? '使用所属组织的飞书账号登录。' : '飞书登录尚未配置完成，请切换到账号密码登录。'+(session.missing?.length ? '待补项目为 '+session.missing.join('、')+'。' : ''));
  say('feishu-state',session.mode==='feishu' ? '已连接飞书' : '尚未连接飞书');
  byId('feishu-state').dataset.connected = String(session.mode==='feishu');
  const role = (session.roles || []).map(r=>roleNames[r] || r);
  const details = [accountRow('当前身份',label)];
  if (linked && session.id && session.id !== person) details.push(accountRow('Open ID',session.id));
  if (linked && session.tenant) details.push(accountRow('企业',session.tenant));
  if (signedIn && role.length) details.push(accountRow('权限',role.join('、')));
  byId('account-detail').replaceChildren(...details);
}
function callbackAddress() {
  const value = byId('origin').value.trim();
  try {
    const url = new URL(value);
    byId('callback').value = url.origin+'/admin/auth/callback';
    byId('card-callback').value = url.origin+'/admin/feishu/card-callback';
  } catch {byId('callback').value = '';byId('card-callback').value='';}
}
function renderFeishu(config) {
  feishu = config;
  const managed = config.managedBy === 'environment';
  byId('app-id').value = config.appId || '';
  byId('tenant-key').value = config.tenantKey || '';
  byId('origin').value = config.origin || window.location.origin;
  callbackAddress();
  if (config.redirectUri) byId('callback').value = config.redirectUri;
  for (const id of ['app-id','app-secret','tenant-key','origin','admin-open-id','card-verification','card-encrypt']) byId(id).disabled = managed;
  byId('card-verification').placeholder=config.hasVerificationToken ? '已保存，留空将保留' : '输入飞书回调配置中的 Verification Token';
  byId('card-encrypt').placeholder=config.hasEncryptKey ? '已保存，留空将保留' : '输入飞书回调配置中的 Encrypt Key';
  byId('app-id').readOnly = config.configured;
  byId('tenant-key').readOnly = config.configured;
  byId('save-feishu').hidden = managed;
  byId('bootstrap-admin').hidden = config.configured;
  byId('admin-open-id').required = false;
  say('save-feishu',config.configured ? '保存飞书设置' : '验证并启用飞书');
  byId('app-secret').required = !config.hasAppSecret && !managed;
  byId('app-secret').placeholder = config.hasAppSecret ? '已保存，留空将保留' : '输入飞书应用密钥';
  say('feishu-hint',managed ? '此应用由服务端环境变量管理。' : config.configured ? '当前企业已绑定。应用密钥留空时保留已保存的密钥。' : '在飞书 API 调试台选择同一应用，通过「获取登录用户信息」查询 tenant_key 和 open_id。验证通过的当前账号将成为首位管理员，如需限定人选可填写 Open ID。');
}
const settingsTabs = ['model','feishu','accounts','approval','external','knowledge-api'];
let approvalController;
let accountsController;
const settingsInfo = {
  model: {form:'settings-form',status:'settings-status',path:'/settings/glm'},
  feishu: {form:'feishu-form',status:'feishu-status',path:'/settings/feishu'},
  accounts: {form:'accounts-content',status:'accounts-status',path:'/settings/accounts'},
  approval: {form:'approval-form',status:'approval-status',path:'/settings/approval'},
  external: {form:'external-form',status:'external-status',path:'/settings/service-links'},
  'knowledge-api': {form:'kb-api-form',status:'kb-api-status',path:'/settings/knowledge-api'}
};
const loadedSettings = new Set();
const linkTypes = ['ticket','store','purchase'];
let savedServiceLinks;
function showSettingsTab(name) {
  for (const tab of settingsTabs) {
    const active = tab === name;
    const link = byId('tab-'+tab);
    link.setAttribute('aria-selected',String(active));
    link.tabIndex = active ? 0 : -1;
    byId('panel-'+tab).hidden = !active;
  }
}
function renderServiceLinks(service) {
  savedServiceLinks = service;
  for (const type of linkTypes) {
    const input = byId('link-'+type);
    input.value = service[type];
    input.setCustomValidity('');
  }
}
function renderKnowledgeApi(config) {
  byId('kb-api-url').value=config.url||'';
  byId('kb-api-auth').value=config.auth||'bearer';
  byId('kb-api-credential').value='';
  byId('kb-api-credential').placeholder=config.hasCredential?'已保存，留空保留现有凭据':'输入访问凭据';
  byId('kb-api-clear').hidden=!config.hasCredential;
  byId('kb-api-credential-row').hidden=byId('kb-api-auth').value==='none';
}
byId('kb-api-auth').addEventListener('change',()=>{
  const hide=byId('kb-api-auth').value==='none';
  byId('kb-api-credential-row').hidden=hide;
  if(hide)byId('kb-api-credential').value='';
});
function saveKnowledgeApi(clearCredential=false) {
  return working(async()=>{
    const auth=byId('kb-api-auth').value;
    const payload={url:byId('kb-api-url').value.trim(),auth};
    if(clearCredential)payload.clearCredential=true;
    else if(auth!=='none' && byId('kb-api-credential').value)payload.credential=byId('kb-api-credential').value;
    const config=await api('/settings/knowledge-api','POST',payload);
    renderKnowledgeApi(config);
    say('kb-api-status',clearCredential?'已移除凭据。':'已保存配置。企业知识库 API 处于未启用状态。');
  },'kb-api-status');
}
byId('kb-api-form').addEventListener('submit',event=>{event.preventDefault();saveKnowledgeApi()});
byId('kb-api-clear').addEventListener('click',()=>{
  if(window.confirm('移除已保存的企业知识库 API 凭据？'))saveKnowledgeApi(true);
});
async function refreshSettings(name,request) {
  if (loadedSettings.has(name)) return;
  const info = settingsInfo[name];
  const form = byId(info.form);
  const retry = document.querySelector('[data-reload="'+name+'"]');
  retry.hidden = true;
  form.inert = true;
  form.setAttribute('aria-busy','true');
  say(info.status,'正在读取配置…');
  try {
    const config = await api(info.path);
    if (request !== routeRequest) return;
    if (name === 'model') {
      session.ai = config;
      showModelStatus();
    } else if (name === 'feishu') renderFeishu(config);
    else if (name === 'accounts') {
      const {accountSettings}=await import('./accounts.js');
      if(request!==routeRequest)return;
      accountsController??=accountSettings(api,say);
      accountsController.load(config);
    }
    else if (name === 'approval') {
      const {approvalForm}=await import('./approval.js');
      if (request!==routeRequest) return;
      approvalController??=approvalForm(api,say,session);
      approvalController.load(config);
    }
    else if (name === 'knowledge-api') renderKnowledgeApi(config);
    else renderServiceLinks(config);
    loadedSettings.add(name);
    form.inert = false;
    say(info.status);
  } catch (error) {
    if (request === routeRequest) {
      say(info.status,error.message,true);
      retry.hidden = false;
    }
  } finally {
    if (request === routeRequest) form.removeAttribute('aria-busy');
  }
}
for (const tab of settingsTabs) {
  const link = byId('tab-'+tab);
  link.addEventListener('keydown',event=>{
    const index = settingsTabs.indexOf(tab);
    const count = settingsTabs.length;
    const position = {ArrowLeft:(index+count-1)%count,ArrowRight:(index+1)%count,Home:0,End:count-1,' ':index}[event.key];
    if (position === undefined || event.altKey || event.ctrlKey || event.metaKey) return;
    event.preventDefault();
    const next = byId('tab-'+settingsTabs[position]);
    next.focus();
    next.click();
  });
  document.querySelector('[data-reload="'+tab+'"]').onclick = ()=>{
    loadedSettings.delete(tab);
    refreshSettings(tab,routeRequest);
  };
}
function configureReviewBack(inboxAllowed) {
  const canEdit = session.canEdit || session.canManage;
  const origin = history.state?.reviewOrigin || appliedHash || '';
  let target = '#knowledge', label = '返回知识目录';
  if (canEdit && /^#draft\/[^/]+(?:\/submission)?$/.test(origin)) {
    target = origin; label = '返回流程编辑页';
  } else if (canEdit && /^#flows(?:\/[^/]+)?$/.test(origin)) {
    target = origin; label = '返回排障流列表';
  } else if (inboxAllowed) {
    target = '#reviews'; label = '返回我的审核';
  } else if (canEdit) {
    target = '#flows'; label = '返回排障流列表';
  }
  const back = byId('review-back');
  back.href = target;
  back.querySelector('span').textContent = label;
  history.replaceState({...history.state,reviewOrigin:target},'');
}

async function route() {
  if (!session) return;
  const hash = location.hash || (session.knowledgeModule?'#knowledge':'#flows');
  if (busy || savingDraft || workflowEditor?.isSaving?.() || (workflowEditor?.isDirty() && hash!==appliedHash && !window.confirm('生成编排尚未保存，确定离开？')) || (currentView==='knowledge-view' && hash!==appliedHash && knowledgeModule && !knowledgeModule.canLeave()) || (currentView === 'draft-view' && editor?.isDirty() && hash !== appliedHash && !window.confirm('有尚未保存的修改，确定离开此草稿？'))) {
    history.replaceState(null,'',appliedHash || '#flows');
    return;
  }
  const request = ++routeRequest;
  const [path,id,retrySource] = hash.slice(1).split('/');
  const switchingSettings = currentView === 'settings' && path === 'settings';
  say('global-status');
  const linked = usingFeishu();
  const inboxAllowed = linked && session.roles?.some(r=>['reviewer','admin'].includes(r));
  const reviewerHome = inboxAllowed && !session.canEdit && !session.canManage;
  if (!session.canEdit && !session.canManage && !(linked && path === 'review' && id) && !reviewerHome) {
    display('access');
    if (path === 'review' && id && session.loginUrl && !linked) {
      byId('access-login').href = '/admin/auth/login?review='+encodeURIComponent(id);
    }
    const loginResult=new URLSearchParams(location.search).get('login');
    if (loginResult==='cancelled') say('global-status','飞书授权已取消，可以重新登录。');
    if (loginResult==='account-updated') say('global-status','账号信息已更新，请重新登录。');
    return;
  }
  try {
    if (path === 'review' && id) {
      configureReviewBack(inboxAllowed);
      display('review-view');
      byId('review-content').replaceChildren(node('p','正在读取审核单…'));
      const review = await api('/reviews/'+encodeURIComponent(id));
      if (request !== routeRequest) return;
      if(review.publicationMode==='direct') document.title='直接发布 · '+platformName;
      disposeReview = renderReview(byId('review-content'),review,{api,session,dateText,refresh:route});
    } else if ((path === 'reviews' && inboxAllowed) || reviewerHome) {
      display('review-inbox');
      byId('review-inbox').replaceChildren(node('p','正在读取审核单…'));
      const rows = await api('/reviews');
      if (request !== routeRequest) return;
      renderInbox(byId('review-inbox'),rows,dateText,route);
    } else if (path === 'analytics' && (session.canEdit || session.canManage)) {
      display('analytics-view');
      const {mountPathAnalysis} = await import('./path-analysis.js');
      if (request !== routeRequest) return;
      analyticsDashboard ??= mountPathAnalysis(byId('analytics-view'),byId('analytics-template'),api);
    } else if (session.knowledgeModule && path === 'knowledge') {
      display('knowledge-view');
      const module=await knowledgeWorkbench();
      if(request!==routeRequest)return;
      const revision=id && /^v[1-9]\d*$/.test(retrySource||'')?Number(retrySource.slice(1)):undefined;
      await module.show(!id?'list':id==='new'?'new':revision?'revision':'detail',id,revision);
      if(request!==routeRequest)return;
      document.title=(!id?routeNames['knowledge-view']:id==='new'?'新建知识':revision?'来源知识 · V'+revision:'知识详情')+' · '+platformName;
    } else if(session.knowledgeModule && path==='import' && !retrySource) {
      let knowledgeId;
      if(id) {
        try { knowledgeId=(await api('/knowledge/by-import/'+encodeURIComponent(id))).id; }
        catch(error){if(error.status!==404)throw error;}
      }
      if(request!==routeRequest)return;
      location.replace(knowledgeId?'#knowledge/'+encodeURIComponent(knowledgeId):id?'#legacy-import/'+encodeURIComponent(id):'#knowledge');
      return;
    } else if(session.knowledgeModule && path==='new' && !retrySource) {
      const module=await knowledgeWorkbench();
      const latest=id?(activeDraft?.flow_id===id?activeDraft:(await api('/flows/'+encodeURIComponent(id)+'/versions'))[0]):null;
      if(request!==routeRequest)return;
      const draftId=latest?.draftId || latest?.id;
      const back=draftId?'#draft/'+encodeURIComponent(draftId):'#flows';
      history.replaceState(null,'',back);
      if(currentView!=='draft-view' || activeDraft?.id!==draftId) await route();
      appliedHash=back;
      await module.choose(id?{flowId:id,knowledgeId:latest?.knowledgeId}:undefined);
      return;
    } else if (path === 'workflow' && (session.canEdit || session.canManage)) {
      const back=byId('workflow-back');
      if (currentView!=='workflow') {
        const fromSettings = currentView==='settings', fromComposer = currentView==='composer';
        back.href = fromSettings || fromComposer || currentView==='library' ? appliedHash || '#flows' : '#flows';
        back.querySelector('span').textContent = fromSettings?'返回系统设置':fromComposer?'返回生成表单':'返回排障流列表';
      }
      display('workflow');
      if (!workflowEditor) await showWorkflow(request);
    } else if (path === 'generation' && id) {
      display('generation');
      watchGeneration(id,request);
    } else if (path === 'preview' && id) {
      display('draft-preview-view');
      const host=byId('draft-preview-view');
      host.replaceChildren(node('p','正在读取预览…'));
      const [{renderDraftPreview},draft]=await Promise.all([import('./titan-preview.js'),api('/drafts/'+encodeURIComponent(id))]);
      if(request!==routeRequest)return;
      const back=()=>{location.hash='#draft/'+encodeURIComponent(id);};
      if(String(draft.revision)!==retrySource){
        host.replaceChildren(node('h1','草稿版本已变化'),anchor('返回编辑器，重新预览','#draft/'+encodeURIComponent(id),'row-link'));
      }else{
        disposeDraftPreview=renderDraftPreview(host,draft,{api,session,onBack:back});
      }
    } else if (path === 'releases' && id) {
      display('release-view');
      const host=byId('release-view');
      host.replaceChildren(node('p','正在读取发布记录…'));
      const {renderReleaseHistory}=await import('./release-history.js');
      if(request!==routeRequest)return;
      await renderReleaseHistory(host,{api,flowId:id,session,dateText,isCurrent:()=>request===routeRequest});
    } else if (path === 'draft' && id) {
      const draft = await api('/drafts/'+encodeURIComponent(id));
      if (request !== routeRequest) return;
      openDraft(draft,retrySource==='submission');
    } else if (path === 'new' || path === 'import' || path==='legacy-import') {
      const targetFlow = path==='new' ? id || null : null;
      if (composeFlow !== targetFlow || composeEntry!==hash) {
        form.reset();
        autoTitle='';
        composeFlow = targetFlow;
        composeEntry=hash;
        kindChanged();
        if (targetFlow && !retrySource) {
          const versions = await api('/flows/'+encodeURIComponent(targetFlow)+'/versions');
          if (request !== routeRequest) return;
          const prior=versions.find(v=>v.draftId===activeDraft?.id) || versions[0];
          if(prior){
            form.elements.kind.value='saved';
            kindChanged();
            await listSources('',{id:prior.sourceId,title:prior.sourceTitle});
            if (request !== routeRequest) return;
          }
        } else if(path==='import' || path==='legacy-import' || (targetFlow && retrySource)){
          const selectedSource=targetFlow?retrySource:id;
          form.elements.kind.value='saved';
          kindChanged();
          await listSources();
          if(request!==routeRequest) return;
          const select=byId('saved-source');
          if(selectedSource) {
            if (!Array.from(select.options).some(opt=>opt.value===selectedSource)) {
              const source=await api('/imports/'+encodeURIComponent(selectedSource));
              if (request!==routeRequest) return;
              select.add(new Option(source.title,source.id));
            }
            select.value=selectedSource;
          }
          else if(select.options.length===2) select.selectedIndex=1;
        }
      }
      say('compose-heading',targetFlow ? '生成新版本' : '新建排障流');
      display('composer');
      if(kind()==='saved' && byId('saved-source').value && !imported) await working(prepareSource,'status');
    } else if (path === 'settings' && session.canManage) {
      const outcome = new URLSearchParams(location.search).get('setup');
      const tab = settingsTabs.includes(id) ? id : outcome ? 'feishu' : 'model';
      if (!switchingSettings) {
        loadedSettings.clear();
        byId('api-key').value = '';
        byId('kb-api-credential').value='';
        byId('app-secret').value = '';
        byId('card-verification').value = '';byId('card-encrypt').value = '';
      }
      display('settings');
      showSettingsTab(tab);
      await refreshSettings(tab,request);
      if (request !== routeRequest) return;
      if (tab==='approval' && new URLSearchParams(location.search).get('directory')==='cancelled') {
        say('approval-search-status','已取消通讯录授权，重新授权后即可搜索。');
        byId('approval-authorize').hidden=false;
      }
      const feedback = {cancelled:'飞书验证已取消，可重新验证。',failed:'飞书验证未完成，请检查应用配置与回调地址。',expired:'飞书验证已过期，请重新发起。',mismatch:'飞书身份与指定企业或管理员不匹配，请检查后重试。'};
      const causes = {tenant:'登录账号所属企业与填写的 Tenant Key 不一致。请核对企业标识并使用该企业的飞书账号。',admin:'当前飞书账号与指定的首位管理员 Open ID 不一致。请核对同一应用下的 Open ID。',session:'本次验证与发起验证的浏览器会话不一致。请使用同一浏览器和平台地址重新验证。',disabled:'当前成员已停用。请联系管理员核对成员权限。',identity:'未能取得所需的飞书身份信息。请核对应用授权与可用范围。'};
      feedback.mismatch = causes[new URLSearchParams(location.search).get('cause')] || feedback.mismatch;
      if (tab === 'feishu' && !id && feedback[outcome]) {byId('feishu-config').open = true;say('feishu-status',feedback[outcome],true);}
    } else {
      const filter=path==='flows' && id ? id : '';
      if(filter!==filteredKnowledgeId){filteredKnowledgeId=filter;page=1;byId('search').value='';byId('series-filter').value='';byId('publication-filter').value='';}
      display('library');
      await refreshLibrary();
    }
    if (request !== routeRequest) return;
    if (currentView !== 'draft-view') {activeDraft = undefined;editor?.destroy?.();editor = undefined;}
    if(currentView==='draft-view' && retrySource==='submission') {
      byId('draft-review').querySelector('.primary')?.focus({preventScroll:true});
      window.scrollTo(0,0);
    } else if (appliedHash !== undefined && hash !== appliedHash && !switchingSettings) {
      window.scrollTo(0,0);
      byId('main').focus({preventScroll:true});
    }
    appliedHash = hash;
  } catch (error) {
    if (request !== routeRequest) return;
    if (path==='preview' || path==='releases'){
      const target=path==='preview'?'draft-preview-view':'release-view';
      display(target);
      byId(target).replaceChildren(node('h1',path==='preview'?'无法打开预览':'无法读取发布记录'),node('p',error.message,'feedback error'),anchor('返回排障流资料库','#flows','row-link'));
      appliedHash=hash;
      return;
    }
    if (path === 'review' || path === 'reviews' || reviewerHome) {
      if (session.authenticated || session.mode === 'local') {
        const view = path === 'review' ? 'review-view' : 'review-inbox';
        display(view);
        const content = byId(path === 'review' ? 'review-content' : view);
        content.replaceChildren(node('h1','无法打开审核单'),node('p',error.message,'feedback error'));
        if (path !== 'review' && (session.canEdit || session.canManage)) content.append(anchor('返回资料库','#flows','secondary action-end'));
      } else if (session.loginUrl && id) byId('access-login').href = '/admin/auth/login?review='+encodeURIComponent(id);
      appliedHash = hash;
      return;
    }
    if (!currentView) {display('library');await refreshLibrary();}
    history.replaceState(null,'',appliedHash || '#flows');
    say('global-status',error.message,true);
  }
}
form.addEventListener('submit',event=>{
  event.preventDefault();
  working(async()=>{
    const method = byId('method').value;
    if (method === 'ai' && !session.ai?.available) throw new Error('请先在系统设置中配置 GLM API Key，或选择本地规则生成。');
    const source = await getSource();
    const payload = {sourceId:source.id,method,requestKey:generateKey};
    if (composeFlow) payload.flowId = composeFlow;
    if (method === 'ai') {
      const prior=recentGeneration;
      if (prior && prior.sourceId===source.id && prior.flowId===(composeFlow || null)) {
        location.hash='#generation/'+encodeURIComponent(prior.requestKey);
        return;
      }
      payload.configId=session.ai.configId;
      const task={requestKey:generateKey,sourceId:source.id,flowId:composeFlow || null};
      say('status','正在提交生成任务…');
      rememberGeneration(task);
      try {
        const accepted=await api('/generations','POST',payload,AbortSignal.timeout(12000));
        if (accepted.requestKey && accepted.requestKey!==task.requestKey) {
          task.requestKey=accepted.requestKey;
          rememberGeneration(task);
        }
      } catch (error) {
        // A lost acknowledgement can still refer to a running task. Read it without resubmitting.
        if (error.status && error.status<500) {rememberGeneration(null);throw error;}
      }
      composeEntry=undefined;
      generateKey=key();
      location.hash='#generation/'+encodeURIComponent(task.requestKey);
      return;
    }
    say('status','正在生成并保存草稿…');
    const draft = await api('/generate','POST',payload);
    composeFlow = undefined;
    form.reset();
    kindChanged();
    const hash = '#draft/'+encodeURIComponent(draft.id);
    history.pushState(null,'',hash);
    appliedHash = hash;
    openDraft(draft);
    window.scrollTo(0,0);
    byId('main').focus({preventScroll:true});
  },'status');
});
byId('settings-form').addEventListener('submit',event=>{
  event.preventDefault();
  working(async()=>{
    const payload = {model:byId('model').value.trim()};
    const apiKey = byId('api-key').value.trim();
    if (apiKey) payload.apiKey = apiKey;
    say('settings-status','正在保存模型设置…');
    session.ai = await api('/settings/glm','POST',payload);
    byId('api-key').value = '';
    generateKey=key();
    showModelStatus();
    say('settings-status','模型设置已保存。');
  },'settings-status');
});
byId('external-form').addEventListener('input',event=>{
  if (event.target instanceof HTMLInputElement) event.target.setCustomValidity('');
});
byId('external-form').addEventListener('submit',event=>{
  event.preventDefault();
  const service = {};
  for (const type of linkTypes) {
    const input = byId('link-'+type);
    service[type] = input.value.trim();
    const state = serviceState(service[type]);
    if (state === 'invalid' || state === 'demo') {
      input.setCustomValidity('请填写正式使用的 HTTPS 地址，或留空。');
      input.reportValidity();
      return;
    }
  }
  working(async()=>{
    say('external-status','正在保存跳转配置…');
    try {
      renderServiceLinks(await api('/settings/service-links','PATCH',{...service,expectedService:savedServiceLinks}));
      say('external-status','跳转配置已保存。');
    } catch (error) {
      if (error.status === 409) {
        const reload = document.querySelector('[data-reload="external"]');
        reload.textContent = '载入最新地址并替换表单';
        reload.hidden = false;
      }
      throw error;
    }
  },'external-status');
});
byId('clear-key').onclick = ()=>{
  if (!window.confirm('移除已保存的 GLM 密钥？重新配置后可继续使用 AI 生成。')) return;
  working(async()=>{
    session.ai = await api('/settings/glm','POST',{clearKey:true});
    byId('api-key').value = '';
    generateKey=key();
    showModelStatus();
    say('settings-status','GLM 密钥已移除。');
  },'settings-status');
};
byId('feishu-form').addEventListener('submit',event=>{
  event.preventDefault();
  working(async()=>{
    const payload = {appId:byId('app-id').value.trim(),tenantKey:byId('tenant-key').value.trim(),origin:byId('origin').value.trim()};
    if (byId('app-secret').value.trim()) payload.appSecret = byId('app-secret').value.trim();
    if (byId('card-verification').value.trim()) payload.verificationToken=byId('card-verification').value.trim();
    if (byId('card-encrypt').value.trim()) payload.encryptKey=byId('card-encrypt').value.trim();
    if (!feishu.configured && byId('admin-open-id').value.trim()) payload.adminOpenId = byId('admin-open-id').value.trim();
    say('feishu-status','正在保存飞书设置…');
    const config = await api('/settings/feishu','POST',payload);
    byId('app-secret').value = '';
    byId('card-verification').value='';byId('card-encrypt').value='';
    say('feishu-status','设置已保存，正在打开飞书登录入口…');
    if (config.verificationUrl) {window.location.assign(config.verificationUrl);return;}
    window.location.assign(new URL('/admin/',config.origin || payload.origin).href);
  },'feishu-status');
});
byId('origin').addEventListener('input',callbackAddress);
for (const id of ['callback','card-callback']) byId('copy-'+id).onclick = async()=>{
  const field = byId(id);
  if (!field.value) return;
  try {
    await navigator.clipboard.writeText(field.value);
    say('feishu-status','回调地址已复制。');
  } catch {
    field.focus();
    field.select();
    say('feishu-status','已选中回调地址，可按 Ctrl+C 或长按复制。');
  }
};
async function logout() {
  if (savingDraft || workflowEditor?.isSaving?.() || (currentView==='knowledge-view' && knowledgeModule && !knowledgeModule.canLeave()) || ((editor?.isDirty() || workflowEditor?.isDirty()) && !window.confirm('有尚未保存的修改，确定退出登录？'))) return;
  await api('/logout','POST',{});
  knowledgeModule?.dispose();
  editor?.destroy?.();
  editor = undefined;
  location.assign('/admin/');
}
for (const id of ['logout','access-logout','header-logout']) byId(id).onclick = ()=>working(logout,'global-status');
byId('search').oninput = ()=>{
  page = 1;
  ++listRequest;
  byId('prev').disabled = true;
  byId('next').disabled = true;
  clearTimeout(searchTimer);
  searchTimer = setTimeout(refreshLibrary,200);
};
byId('flow-page-size').onchange=byId('publication-filter').onchange=byId('series-filter').onchange=()=>{
  page=1;
  clearTimeout(searchTimer);
  refreshLibrary();
};
byId('retry-workflow').onclick=()=>showWorkflow(routeRequest);
byId('prev').onclick = ()=>{if (page > 1) {page--;refreshLibrary();}};
byId('next').onclick = ()=>{page++;refreshLibrary();};
byId('versions').addEventListener('toggle',showVersions);
const fold=byId('nav-fold');
fold.onclick=()=>{
  const collapsed=document.body.classList.toggle('nav-collapsed');
  fold.setAttribute('aria-expanded',String(!collapsed));
  fold.setAttribute('aria-label',collapsed?'展开侧栏':'收起侧栏');
  fold.title=fold.getAttribute('aria-label');
  fold.textContent=collapsed?'»':'«';
};
document.addEventListener('click',event=>{
  for(const item of document.querySelectorAll('.row-more[open]'))if(!item.contains(event.target))item.open=false;
});
document.addEventListener('keydown',event=>{
  if(event.key==='Escape'){
    const item=document.activeElement?.closest('.row-more[open]');
    if(item){item.open=false;item.querySelector('summary').focus();}
  }
});
window.addEventListener('hashchange',route);
window.addEventListener('beforeunload',event=>{if (editor?.isDirty() || knowledgeModule?.isDirty() || workflowEditor?.isDirty()) {event.preventDefault();event.returnValue='';}});
async function connect() {
  try {
    session = await api('/session');
    const catalog=session.seriesCatalog || [];
    byId('series-filter').replaceChildren(new Option('全部车系',''),...catalog.map(item=>new Option(item.name,item.code)));
    byId('series-filter-label').hidden=!catalog.length;
    try {
      const stored=JSON.parse(sessionStorage.getItem(generationStorageKey()));
      if (typeof stored?.requestKey==='string') rememberGeneration(stored);
    } catch { /* A blocked or expired browser session can still use the task URL. */ }
    renderIdentity();
    showModelStatus();
    await route();
  } catch (error) {say('global-status','平台连接失败。'+error.message+' 刷新页面可重试。',true);}
}
connect();


async function refreshMembers() {
  if (!byId('member-settings').open || !session?.canManage || session.mode !== 'feishu') return;
  say('member-status','正在读取成员…');
  try {
    const result = await api('/members');
    const list = document.createDocumentFragment();
    for (const member of result) {
      const row = node('div',undefined,'member-row');
      const roles = member.roles || [];
      const label = roles.filter(role=>role !== 'member').map(role=>roleNames[role] || role).join('、') || '普通成员';
      const info = node('span',member.id);
      info.append(node('small',' · '+label+(member.active ? '' : ' · 已停用')));
      const edit = node('button','修改','text-button');
      edit.type = 'button';
      edit.onclick = ()=>{
        byId('member-id').value = member.id;
        for (const option of byId('member-form').elements['member-role']) option.checked = roles.includes(option.value);
        byId('member-active').checked = member.active;
        byId('member-form').elements['member-role'][0].focus();
      };
      row.append(info,edit);
      list.append(row);
    }
    byId('member-list').replaceChildren(list);
    say('member-status');
  } catch (error) {say('member-status',error.message,true);}
}
byId('member-settings').addEventListener('toggle',refreshMembers);
byId('member-form').addEventListener('submit',event=>{
  event.preventDefault();
  working(async()=>{
    const roles = Array.from(byId('member-form').elements['member-role']).filter(option=>option.checked).map(option=>option.value);
    await api('/members','POST',{id:byId('member-id').value.trim(),roles,active:byId('member-active').checked});
    await refreshMembers();
    byId('member-form').reset();
    say('member-status','成员权限已保存。');
  },'member-status');
});



