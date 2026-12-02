import {createFlowCanvas,footerActions} from './flow-canvas.js';
import {editPublishedButton} from './review.js';
const serviceTools=await import('./service-links.js').catch(()=>null);

const style = document.createElement('link');
style.rel = 'stylesheet';
style.href = '/admin/editor.css';
document.head.append(style);
const titanStyle=style.cloneNode();
titanStyle.href='/admin/titan-editor.css';
document.head.append(titanStyle);

const text = (tag, value = '', className = '') => {
  const node = document.createElement(tag);
  node.textContent = value;
  if (className) node.className = className;
  return node;
};
function button(name, action, className = 'de-button') {
  const node = text('button', name, className);
  node.type = 'button';
  node.onclick = action;
  return node;
}
function field(name, value, set, options = {}) {
  const label = text('label', '', 'de-field');
  label.append(text('span', name));
  const control = document.createElement(options.multiline ? 'textarea' : options.choices ? 'select' : 'input');
  if (options.choices) {
    for (const [key, title] of options.choices) control.append(new Option(title, key));
  } else if (options.multiline) control.rows = options.rows || 3;
  else control.type = 'text';
  control.value = value ?? '';
  control.oninput = () => set(control.value);
  label.append(control);
  return label;
}
const manual = () => ({editor:'编辑', note:'编辑在流程配置中补充，需技术复核。'});
const inspectorWidthKey='flow-editor.wide-inspector';
const stackedInspector=()=>window.matchMedia('(max-width: 899px)').matches;

export function renderEditor(container, initial, onSave, editorOptions={}) {
  let draft = initial;
  let graph = structuredClone(draft.graph);
  const originalLanguage=serviceTools?.articleLocale(graph) || 'und';
  let selected = graph.steps.find(s => s.id === graph.entry)?.id || graph.steps[0]?.id;
  let dirty = false;
  let busy = false;
  const stale = draft.state==='editing' && draft.editBaseReleaseId && draft.editBaseCurrent===false;
  const editable = editorOptions.canEdit!==false && !stale && (!draft.state || draft.state === 'editing');
  const editingPublished = editable && Boolean(draft.editBaseReleaseId);
  const serviceDestinations=editorOptions.serviceDestinations===true;
  let frame = 0;
  const mediaModule=editorOptions.businessRules?import('./step-media.js'):null;
  const richBody=editorOptions.stepBodies?Promise.all([import('./step-media.js'),import('./step-body.js')]):null;
  container.replaceChildren();
  const shell = text('section', '', 'draft-editor');
  const top = text('div','','de-top');
  const title = text('h1',graph.title);
  const meta = text('span','','de-meta');
  const status = text('p','','de-status');
  status.setAttribute('role','status');
  const save = button('保存草稿', persist, 'de-save');
  const back=text('a','‹  排障流','de-back');
  back.href='#flows';back.setAttribute('aria-label','返回排障流资料库');
  const info = text('div','','de-heading');
  const stateBadge=text('span','','de-state-badge');
  const headingLine=text('div','','de-heading-line');
  headingLine.append(title,stateBadge);info.append(headingLine,meta);
  const tools=text('div','','de-tools');
  const preview=button('预览',()=>savedAction(editorOptions.onOpenPreview));
  const publish=button(draft.editBaseReleaseId?'发布更新':'发布检查',()=>savedAction(editorOptions.onOpenPublish),'de-button de-publish');
  const exportGraph=button('导出草稿 JSON',()=>{
    const blob=new Blob([JSON.stringify(graph,null,2)],{type:'application/json;charset=utf-8'});
    const url=URL.createObjectURL(blob);
    const a=document.createElement('a');a.href=url;a.download='排障流草稿-'+draft.id+'.json';
    a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
  });
  const addStep = button('添加步骤',()=>{
    const step = {id:'s-'+crypto.randomUUID(),kind:'step',actor:'owner',scope:'general',
      title:'新增步骤',body:'',evidence:manual(),actions:[]};
    graph.steps.push(step);
    if (!graph.entry) graph.entry=step.id;
    selected=step.id;
    change();draw();canvas.focusStep(step.id);
    detail.querySelector('input')?.focus({preventScroll:true});
  });
  const seriesButton=button('适用系列',openSeries);
  seriesButton.setAttribute('aria-haspopup','dialog');
  if(editable && editorOptions.onOpenPublish) tools.append(publish);
  if(editorOptions.onOpenPreview) tools.append(preview);
  if(editable) tools.append(save);
  if(editorOptions.canEdit && draft.canEditPublished) tools.append(editPublishedButton(editorOptions.api,draft.id,status,'de-save'));
  top.append(info,tools);
  const workspace = text('div','','de-workspace');
  try {workspace.classList.toggle('de-wide',localStorage.getItem(inspectorWidthKey)==='wide');} catch {}
  const canvasHost = text('section','','de-canvas-host');
  canvasHost.setAttribute('aria-label','流程画布');
  const detail = text('section','','de-detail');
  detail.setAttribute('aria-label','步骤配置');
  const widthToggle=button(workspace.classList.contains('de-wide')?'恢复默认宽度':'加宽配置区',()=>{
    const wide=workspace.classList.toggle('de-wide');
    widthToggle.textContent=wide?'恢复默认宽度':'加宽配置区';
    try {localStorage.setItem(inspectorWidthKey,wide?'wide':'normal');} catch {}
  },'de-button de-width-toggle');
  const settings = document.createElement('details');
  settings.className='de-settings';
  workspace.append(canvasHost, detail);
  const bar = text('div','','de-settings-bar');
  let titleInput;
  if(editingPublished) {
    const titleField=field('流程标题',graph.title,value=>{
      graph.title=value;
      if(draft.graph.customTitle || value.trim()!==draft.graph.title.trim()) graph.customTitle=true;
      else delete graph.customTitle;
      title.textContent=value;title.title=value;change();
    });
    titleField.classList.add('de-title-edit');
    titleInput=titleField.querySelector('input');
    titleInput.maxLength=200;
    bar.append(titleField);
  }
  const description=text('label','','de-description');
  const descriptionField=text('textarea','','de-description-input');
  descriptionField.rows=2;
  descriptionField.value=graph.description || '';
  descriptionField.readOnly=!editable;
  descriptionField.placeholder=editable?'填写流程说明':'暂无流程说明';
  descriptionField.oninput=()=>{graph.description=descriptionField.value;change();};
  description.append(text('span','流程说明'),descriptionField);
  const language=field('文章语种',null,value=>{graph.language=value;setLanguageHint(value);change();},{choices:[]});
  const languageSelect=language.querySelector('select');
  const languageHint=text('small');
  languageHint.id='draft-language-hint';
  languageSelect.setAttribute('aria-describedby',languageHint.id);
  const languageRow=text('div','','de-language');
  languageRow.append(language,languageHint);
  const utility=text('div','','de-settings-tools');
  utility.append(exportGraph);
  if(editorOptions.seriesCatalog?.length)utility.append(seriesButton);
  const config=text('div','','de-settings-pane');
  bar.append(description,languageRow,utility);
  config.append(bar,settings);config.hidden=true;
  const tabs=text('div','','de-tabs');tabs.setAttribute('role','group');tabs.setAttribute('aria-label','编辑视图');
  const editTab=button('可视化编辑',()=>switchTab(false),'de-tab');
  const settingsTab=button('流程设置',()=>switchTab(true),'de-tab');
  function switchTab(showSettings){
    workspace.hidden=showSettings;config.hidden=!showSettings;
    editTab.setAttribute('aria-pressed',String(!showSettings));settingsTab.setAttribute('aria-pressed',String(showSettings));
    if(showSettings)settings.open=true;
  }
  tabs.append(editTab,settingsTab);switchTab(false);
  shell.append(back,top,status,tabs,workspace,config);
  container.append(shell);
  const canvas = createFlowCanvas(canvasHost, (id,actionId,actionType)=>{
    if (busy) return;
    if (selected!==id) {
      selected=id;
      drawStep(graph.steps.find(step=>step.id===id));
      canvas.update(graph,selected);
      detail.scrollTop=0;
    }
    if (stackedInspector()) detail.scrollIntoView({block:'start'});
    if(actionType) {
      const rows=Array.from(detail.querySelectorAll('.de-action'));
      const row=rows.find(r=>r.dataset.actionId===actionId) || rows.find(r=>r.dataset.actionType===actionType);
      const field=row?.querySelector('input[type=url]') || row?.querySelector('input');
      if(row)row.open=true;
      field?.focus({preventScroll:true});row?.scrollIntoView({block:'center'});
    }
  },editable?addStep:null);

  function sync() {
    title.textContent=graph.title;
    title.title=graph.title;
    const label=editingPublished?'更新草稿':stale?'更新已过期':draft.state==='published'?'已发布':editable?'草稿':'只读';
    stateBadge.textContent=label;
    meta.textContent=[...(graph.seriesCodes || []),serviceTools?.articleLanguageLabel?.(serviceTools.articleLocale(graph)), '修订 '+draft.revision].filter(Boolean).join('  ·  ');
    if(titleInput) titleInput.disabled=busy;
    description.inert=busy;
    languageSelect.disabled=busy || !editable;
    seriesButton.disabled=busy;
    save.disabled = busy || !dirty || !editable;
    preview.disabled=busy;publish.disabled=busy;
    addStep.disabled = busy || !editable || graph.steps.length>=512;
    detail.inert=busy;
  }
  function change() {
    if (busy || !editable) return;
    if (!dirty) {
      dirty = true;
      sync();
    }
    if (status.textContent!=='有修改待保存') status.textContent = '有修改待保存';
  }
  function updateCanvas() {
    if (frame) return;
    frame=requestAnimationFrame(()=>{frame=0;canvas.update(graph,selected);});
  }
  function stepOptions(steps) {
    const names=new Set(), duplicates=new Set();
    for (const step of steps) {
      if (names.has(step.title)) duplicates.add(step.title);
      names.add(step.title);
    }
    return steps.map(step=>[step.id,duplicates.has(step.title) || !step.title
      ? (step.title || '未命名步骤')+'（步骤 '+(graph.steps.indexOf(step)+1)+'）' : step.title]);
  }
  function locatePathItem(stepId, actionId) {
    const step=graph.steps.find(s=>s.id===stepId);
    if (!step || busy) return;
    switchTab(false);
    selected=stepId;
    settings.open=false;
    drawStep(step);
    canvas.update(graph,selected);
    canvas.focusStep(selected);
    const row=Array.from(detail.querySelectorAll('.de-action')).find(el=>el.dataset.actionId===actionId);
    if(row)row.open=true;
    const facts=row?.querySelector('.de-facts');
    if(facts) facts.open=true;
    const control=facts?.querySelector('summary') || row?.querySelector('input') || detail.querySelector('input');
    control?.focus({preventScroll:true});
    (row || detail).scrollIntoView({block:'nearest'});
    if(!row) detail.scrollTop=0;
  }

  function pathIssues(warnings) {
    const list=text('ul','','de-path-issues');
    list.setAttribute('aria-label','待核对的路径');
    const sourceOf=new Map();
    for(const step of graph.steps) for(const action of step.actions || []) sourceOf.set(action.id,{step,action});
    for(const warning of warnings) {
      const item=text('li');
      item.append(text('p',warning.message));
      const actions=text('div','','action-row');
      const step=graph.steps.find(s=>s.id===warning.stepId);
      if(step) actions.append(button('查看步骤「'+step.title+'」',()=>locatePathItem(step.id),'de-link'));
      const branch=Array.isArray(warning.path) && sourceOf.get(warning.path.at(-1));
      if(branch) actions.append(button('查看按钮「'+branch.action.label+'」',()=>locatePathItem(branch.step.id,branch.action.id),'de-link'));
      if(actions.childElementCount) item.append(actions);
      list.append(item);
    }
    return list;
  }

  function openSeries() {
    if(busy) return;
    const dialog=document.createElement('dialog');
    dialog.className='de-series-dialog';
    const heading=text('h2','适用系列');
    heading.id='de-series-title';
    dialog.setAttribute('aria-labelledby',heading.id);
    const help=text('p','可多选。发布后，车主可在所选系列中找到这篇排障流。','de-hint');
    const list=text('fieldset','','de-series-picker');
    list.setAttribute('aria-label','适用产品系列');
    list.disabled=!editable;
    const original=new Set(graph.seriesCodes || []);
    const chosen=new Set(original);
    const actions=text('div','','de-series-actions');
    const count=text('span','','de-hint');
    count.setAttribute('role','status');
    const updateCount=()=>{count.textContent='已选 '+chosen.size+' 个系列';};
    for(const series of editorOptions.seriesCatalog) {
      const label=document.createElement('label');
      const check=document.createElement('input');
      check.type='checkbox';check.checked=chosen.has(series.code);
      check.onchange=()=>{if(check.checked) chosen.add(series.code);else chosen.delete(series.code);updateCount();};
      label.append(check,text('span',series.name),text('small',series.code));list.append(label);
    }
    actions.append(count,button(editable?'取消':'关闭',()=>dialog.close()));
    if(editable) actions.append(button('应用',()=>{
      if(original.size!==chosen.size || [...chosen].some(code=>!original.has(code))) {
        graph.seriesCodes=[...chosen];change();
      }
      dialog.close();
    },'de-save'));
    dialog.append(heading,help,list,actions);
    dialog.addEventListener('close',()=>{dialog.remove();seriesButton.focus({preventScroll:true});},{once:true});
    shell.append(dialog);
    updateCount();dialog.showModal();
    (list.querySelector('input:checked:not(:disabled)') || list.querySelector('input:not(:disabled)') || actions.querySelector('button')).focus();
  }
  function drawSettings() {
    const open = settings.open;
    const warnings=Array.isArray(graph.pathWarnings)?graph.pathWarnings.filter(w=>typeof w?.message==='string'):[];
    const automatic=new Set(warnings.map(w=>w.message));
    const summary=text('summary','流程属性与编辑备注');
    settings.replaceChildren(summary);
    const box = text('div','','de-form');
    const update = key => v => { graph[key]=v; change(); };
    if(!titleInput && draft.titleKnowledgeId && !graph.customTitle) {
      const nameBox=text('div','','de-field');
      const nameLabel=text('label','流程名称（随知识标题更新）');
      const name=document.createElement('input');
      name.id='de-knowledge-title';nameLabel.htmlFor=name.id;
      name.value=graph.title;name.readOnly=true;
      nameBox.append(nameLabel,name);box.append(nameBox);
    } else if(!titleInput) {
      box.append(field('流程名称',graph.title,v=>{graph.title=v;title.textContent=v;title.title=v;change();}));
    }
    box.append(field('适用范围',graph.applicability,update('applicability')),
      field('入口步骤',graph.entry,v=>{graph.entry=v; change();updateCanvas();},
        {choices:stepOptions(graph.steps.filter(s=>s.kind!=='resolved'))}),
      field(warnings.length?'其他待核对事项（每行一项）':'待核对事项（每行一项）',(graph.gaps || []).filter(item=>!automatic.has(item)).join('\n'),v=>{
        graph.gaps=[...v.split(/\r?\n/).map(x=>x.trim()).filter(Boolean),...automatic];change();
      },{multiline:true}));
    if(warnings.length) settings.append(pathIssues(warnings));
    settings.append(box); settings.open=open;
    if (!editable) for (const item of box.querySelectorAll('input,textarea,select')) item.disabled=true;
  }

  function usedFactNames() {
    const names=new Set();
    const collect=facts=>Object.keys(facts || {}).forEach(name=>names.add(name));
    for(const step of graph.steps) {
      collect(step.requires);collect(step.stopWhen);collect(step.end?.requires);
      for(const answer of step.actions || []) {collect(answer.when);collect(answer.sets);}
    }
    return names;
  }
  function recordedFacts(action,names) {
    const disclosure=text('details','','de-facts');
    disclosure.append(text('summary','选择此按钮后记录的条件'));
    disclosure.addEventListener('toggle',()=>{
      if(!disclosure.open || disclosure.querySelector('.de-form')) return;
      const box=text('div','','de-form');
      box.append(text('p','仅记录这个回答能确定的事实。','de-hint'));
      for(const name of names) {
        const setting=field(name,action.sets?.[name] || '',value=>{
          if(value) action.sets={...action.sets,[name]:value};
          else {
            delete action.sets?.[name];
            if(action.sets && !Object.keys(action.sets).length) delete action.sets;
          }
          change();
        },{choices:[['','不改变'],['confirmed','设为已确认'],['denied','设为已否认'],['unknown','重置为未知']]});
        setting.querySelector('select').disabled=!editable;
        box.append(setting);
      }
      disclosure.append(box);
    });
    return disclosure;
  }
  function evidenceReview(item,gap) {
    const box=text('div','','de-form');
    let note='';
    const entry=field('核对说明',note,value=>{note=value.trim();apply.disabled=!note;},{multiline:true,rows:2});
    const apply=button('记录人工核对',()=>{
      if(!editable || !note) return;
      item.evidence={editor:'编辑',note};
      graph.gaps=(graph.gaps || []).filter(message=>message!==gap);
      change();draw();
    },'de-button');
    apply.disabled=true;
    box.append(text('p','原文依据待核对。核对这项内容后，可记录判断依据。','de-hint'),entry,apply);
    return box;
  }
  function canMarkUnsuccessful(step) {
    return ['step','stop'].includes(step.kind) && !step.actions?.some(action=>['continue','resolved'].includes(action.type));
  }
  function updateOutcomeField(step,select) {
    const available=canMarkUnsuccessful(step);
    if (!available) delete step.analyticsOutcome;
    select.closest('label').hidden=!available;
    select.disabled=!editable || !available;
    select.value=step.analyticsOutcome || '';
  }
  function drawStep(step) {
    detail.replaceChildren();
    if (!step) { detail.append(text('h2','步骤配置'),text('p','添加步骤后可在这里编辑内容。','de-hint')); return; }
    const head=text('div','','de-inspector-title');
    const heading=text('div','','de-inspector-heading');
    heading.append(text('h2','步骤配置'),text('span','步骤 '+(graph.steps.indexOf(step)+1)+(step.kind==='complete'?' · 排障完成':''),'de-index'));
    const controls=text('div','','de-inspector-controls');
    const jump=button('按钮配置',()=>{
      const target=detail.querySelector('.de-buttons-title h3');
      if (!target) return;
      target.focus({preventScroll:true});
      if (stackedInspector()) target.scrollIntoView({block:'start'});
      else detail.scrollTop+=target.getBoundingClientRect().top-detail.getBoundingClientRect().top-16;
    },'de-button');
    if (editorOptions.stepButtons || step.kind==='step') controls.append(jump);
    controls.append(widthToggle);
    head.append(heading,controls);
    const box=text('div','','de-form');
    const update=key=>value=>{step[key]=value;change();updateCanvas();};
    const plainBody=field('操作说明',step.body,update('body'),{multiline:true,rows:4});
    const mediaSlot=text('div');
    const bodySlot=richBody?mediaSlot:plainBody;
    box.append(field('步骤名称',step.title,value=>{
      step.title=value;change();updateCanvas();
      if (settings.open) drawSettings();
    }),bodySlot,
      field('判断问题',step.question,update('question')));
    detail.append(head,box);
    function showMedia(){
      if(richBody) {
        richBody.then(([{renderStepMedia},bodyTools])=>{
          if(mediaSlot.isConnected) mediaSlot.replaceChildren(renderStepMedia({api:editorOptions.api,draft,step,graph,editable,onChange:change,bodyTools}));
        }).catch(()=>{plainBody.querySelector('textarea').disabled=!editable;mediaSlot.replaceChildren(plainBody);});
        return;
      }
      if(!mediaModule)return;
      mediaModule.then(({renderStepMedia})=>{
        if (mediaSlot.isConnected) mediaSlot.replaceChildren(renderStepMedia({api:editorOptions.api,draft,step,graph,editable,onChange:change}));
      }).catch(()=>{if(mediaSlot.isConnected) mediaSlot.textContent='步骤媒体暂时无法加载。';});
    }
    if(richBody)showMedia();
    else if(mediaModule){detail.append(mediaSlot);showMedia();}
    if (step.evidence===null) detail.append(evidenceReview(step,'步骤 '+step.id+' 的依据待核对'));
    const attributes=text('details','','de-attributes');
    const attrsSummary=text('summary','步骤属性');
    attrsSummary.append(text('small',[
      ({step:'检查步骤',stop:'停止排障',complete:'排障完成',resolved:'已解决'})[step.kind],
      step.actor==='professional'?'专业人员':'车主',step.scope==='restricted'?'受限':'通用'].filter(Boolean).join(' · ')));
    attributes.append(attrsSummary);
    const attrForm=text('div','','de-form');
    const kinds=[['step','检查步骤'],['stop','停止排障']];
    if(serviceDestinations || step.kind==='complete')kinds.push(['complete','排障完成']);
    if (step.kind==='resolved') kinds.unshift(['resolved','已解决']);
    attrForm.append(field('操作类别',step.actor,update('actor'),{choices:[['owner','常规操作'],['professional','专业维修操作（显示风险提示）']]}),
      field('步骤类型',step.kind,value=>{
        if (!editorOptions.stepButtons && value==='stop' && step.actions?.length && !window.confirm('停止步骤会移除当前步骤的按钮，继续更改？')) {
          drawStep(step); return;
        }
        if (editorOptions.stepButtons && ['stop','complete'].includes(value) && step.actions?.some(a=>a.sets)) {
          if(!window.confirm('改为结束步骤将清除按钮记录的观察结果。继续更改？')) {drawStep(step);return;}
          for(const a of step.actions) delete a.sets;
        }
        if (step.kind==='resolved' && value!=='resolved') {
          if (!window.confirm('更改类型将移除此步骤的结束规则，继续更改？')) {drawStep(step);return;}
          delete step.end;
          for (const node of graph.steps) for (const action of node.actions || []) {
            if (action.target===step.id && action.type==='resolved') action.type='continue';
          }
        }
        step.kind=value;
        if (value==='stop' || value==='complete') {
          if(editorOptions.stepButtons) step.customButtons=true;
          else step.actions=[];
        }
        change();draw();
      },{choices:kinds}),
      field('操作范围',step.scope,update('scope'),{choices:[['general','通用'],['restricted','受限操作（显示风险提示）']]}),
      field('安全提示',step.safety,update('safety'),{multiline:true,rows:2}));
    const outcome=field('到达本步骤时，如何计入路径分析',step.analyticsOutcome || '',value=>{
      if(value==='unsuccessful') step.analyticsOutcome=value; else delete step.analyticsOutcome;
      change();
    },{choices:[['','不标记结果'],['unsuccessful','计为未自助成功']]});
    const outcomeSelect=outcome.querySelector('select');
    outcomeSelect.dataset.analyticsOutcome='true';
    updateOutcomeField(step,outcomeSelect);
    attrForm.append(outcome);
    attributes.append(attrForm,advancedAttributes(step));
    detail.append(attributes);
    if (editorOptions.stepButtons || step.kind==='step') drawButtons(step);
    else detail.append(text('p',step.kind==='stop'?'此步骤停止排障并转至售后服务。':'此步骤结束排障。','de-hint de-terminal'));
    if(step.evidence?.note){
      const provenance=text('details','','de-attributes');
      provenance.append(text('summary','步骤依据'),text('p',step.evidence.note,'de-hint'));
      if(step.evidence.editor)provenance.append(text('p',step.evidence.editor,'de-hint'));
      detail.append(provenance);
    }
    if (graph.steps.length>1) detail.append(button('删除此步骤',()=>{
      if (step.id===graph.entry) {status.textContent='请先在流程设置中选择其他入口，再删除此步骤。';return;}
      const incoming=graph.steps.filter(s=>s.id!==step.id && s.actions?.some(a=>a.target===step.id));
      if (incoming.length) {status.textContent='请先修改这些步骤中指向此处的按钮：'+incoming.map(s=>s.title).join('、');return;}
      if (!window.confirm('删除“'+step.title+'”？')) return;
      graph.steps=graph.steps.filter(s=>s!==step);selected=graph.entry;change();draw();canvas.focusStep(selected);
    },'de-link de-delete'));
    if (!editable) for (const el of detail.querySelectorAll('input,select,textarea,button')) {
      if (!controls.contains(el)) el.disabled=true;
    }
  }

  function advancedAttributes(step) {
    const advanced=text('details','','de-advanced');
    advanced.append(text('summary','条件与素材'));
    const keys=['phase','requires','stopWhen','media','supplements'];
    const extra=Object.fromEntries(keys.filter(k=>step[k]!==undefined).map(k=>[k,step[k]]));
    // End-rule provenance is persisted alongside the rule and stays outside the inspector.
    if (step.end) extra.end={approved:step.end.approved,requires:step.end.requires};
    const area=document.createElement('textarea');
    area.rows=5;area.value=JSON.stringify(extra,null,2);area.setAttribute('aria-label','节点条件及素材 JSON');
    const result=text('p','','de-hint');result.setAttribute('role','status');
    const apply=button('应用节点条件',()=>{
      try {
        const value=JSON.parse(area.value);
        if (!value || Array.isArray(value) || typeof value!=='object' ||
          Object.keys(value).some(k=>!keys.includes(k) && !(k==='end' && step.kind==='resolved'))) throw Error('包含无效的节点条件字段');
        if (value.end && (typeof value.end!=='object' || Object.keys(value.end).some(k=>!['approved','requires'].includes(k)))) throw Error('结束规则字段无效');
        for (const key of keys) {
          if (Object.hasOwn(value,key)) step[key]=value[key]; else delete step[key];
        }
        if (step.kind==='resolved') {
          if (value.end) step.end={...value.end,evidence:step.end?.evidence || manual()};
          else delete step.end;
        }
        change();result.textContent='已应用到当前步骤。';
      } catch (error) {result.textContent=error.message;}
    });
    advanced.append(area,apply,result);
    return advanced;
  }

  function drawButtons(step) {
    const section=text('section','','de-buttons');
    const header=text('div','','de-buttons-title');
    const inherited=editorOptions.stepButtons && step.kind==='stop' && !step.customButtons && !step.actions?.length;
    const actions=inherited?footerActions(step).map(action=>({
      ...action,id:'a-'+crypto.randomUUID(),evidence:manual()
    })):(step.actions || []);
    function commitButtons() {
      step.actions=actions;
      if(editorOptions.stepButtons) step.customButtons=true;
      const outcomeSelect=detail.querySelector('[data-analytics-outcome]');
      if(outcomeSelect) updateOutcomeField(step,outcomeSelect);
      change();
    }
    const add=button('添加按钮',()=>{
      actions.push({id:'a-'+crypto.randomUUID(),label:'新按钮',type:'ticket',evidence:manual()});
      commitButtons();drawStep(step);updateCanvas();
      const last=detail.querySelector('.de-action:last-of-type');
      if(last){last.open=true;last.querySelector('input')?.focus();}
    },'de-button de-add-action');
    add.disabled=actions.length>=64;
    const heading=text('h3','按钮与跳转');
    heading.tabIndex=-1;
    header.append(heading,add);
    section.append(header);
    if(actions.length){
      const colhead=text('div','','de-action-colhead');
      colhead.append(text('span','按钮文案'),text('span','目标步骤'));
      section.append(colhead);
    }
    if (editorOptions.businessRules && step.gateRole==='tools' && step.sourceBlockIds?.length &&
        graph.steps.some(s=>s!==step && s.kind==='step' && s.gateRole==='tools' && JSON.stringify(s.sourceBlockIds)===JSON.stringify(step.sourceBlockIds))) {
      section.append(text('p','保存后，同一工具清单的其他入口也会使用这些购买按钮。','de-hint'));
    }
    const targets=graph.steps.filter(s=>s.id!==step.id);
    const options=stepOptions(targets);
    const factNames=usedFactNames();
    for (const [index,action] of actions.entries()) {
      const row=text('details','','de-action');
      row.dataset.actionId=action.id;
      row.dataset.actionType=action.type;
      const summary=text('summary','','de-action-summary');
      const caption=text('span',action.label || '未命名按钮');
      const targetLabel=text('span');
      const updateSummary=()=>{
        caption.textContent=action.label || '未命名按钮';
        const to=graph.steps.find(s=>s.id===action.target);
        targetLabel.textContent=to?(String(graph.steps.indexOf(to)+1).padStart(2,'0')+'  '+to.title):
          ({ticket:'提交工单',store:'查找门店',purchase:'购买工具或配件'})[action.type] || '选择目标步骤';
      };
      updateSummary();
      summary.append(caption,targetLabel,text('span',editable?'编辑':'查看','de-action-open'));
      row.append(summary);row.addEventListener('input',updateSummary);
      const fieldGrid=text('div','','de-form de-action-fields');
      const destination=text('div','','de-action-targets');
      const externalLink=text('a','','de-button de-purchase-preview');
      externalLink.target='_blank';externalLink.rel='noopener noreferrer';
      function updateExternalLink() {
        const service=['ticket','store'].includes(action.type) || (serviceDestinations && action.type==='purchase');
        const href=action.url || (service && graph.service?.[action.type]) || '';
        const url=URL.canParse(href)?new URL(href):null;
        externalLink.hidden=!/^https:\/\//i.test(href) ||
          url?.protocol!=='https:' || Boolean(url.username || url.password) || (service && serviceTools && !serviceTools.serviceHref(href));
        if (externalLink.hidden) {externalLink.removeAttribute('href');return;}
        externalLink.href=url.href;
        externalLink.textContent='预览「'+(action.label || '按钮')+'」链接';
        externalLink.setAttribute('aria-label',externalLink.textContent+'（在新标签页打开）');
      }
      function targetField() {
        destination.replaceChildren();
        const service=editorOptions.stepButtons && (action.type==='ticket' || (serviceDestinations && action.type==='store'));
        const serviceName=({ticket:'工单',store:'门店',purchase:'购买'})[action.type];
        destination.classList.toggle('de-purchase-fields',action.type==='purchase' || service);
        if (action.type==='purchase' || service) {
          const hint=text('p','','de-hint');
          function updateHint() {
            const purchase=action.type==='purchase';
            if(purchase && !serviceDestinations){hint.textContent='购买页在新标签页打开，返回后可继续当前步骤。';return;}
            const effective=action.url || graph.service?.[action.type],state=serviceTools?.serviceState(effective);
            const message=({demo:'当前为演示地址，车主无法打开。',missing:'尚未配置地址。',invalid:'请输入有效的 HTTPS 地址。'})[state] || (purchase?'购买页在新标签页打开。':'');
            hint.textContent=(action.url?'使用此按钮的专属地址。':'留空使用系统默认地址。')+message;
          }
          const url=field(service?serviceName+'链接（HTTPS）':'购买链接（HTTPS）',action.url,v=>{
            if(v.trim())action.url=v.trim();else delete action.url;
            commitButtons();updateExternalLink();updateHint();if(service)updateCanvas();
          });
          url.querySelector('input').type='url';
          if(service || serviceDestinations)url.querySelector('input').placeholder='https://';
          if(!service) {
            const sku=field(editorOptions.stepButtons?'商品 SKU（选填）':'商品 SKU',action.sku,v=>{
              if(v.trim())action.sku=v.trim();else delete action.sku;
              commitButtons();
            });
            destination.append(sku);
          }
          updateHint();destination.append(url,hint);
          updateExternalLink();
          destination.append(externalLink);
          return;
        }
        if (!['continue','resolved'].includes(action.type)) return;
        const choices=[...options];
        if (action.target && !choices.some(([id])=>id===action.target)) choices.unshift([action.target,'目标已失效，请重新选择']);
        destination.append(field('目标步骤',action.target || '',id=>{
          const wasContinue=action.type==='continue';
          if (id) action.target=id; else delete action.target;
          action.type=targets.find(s=>s.id===id)?.kind==='resolved'?'resolved':'continue';
          if (action.type==='resolved') delete action.sets;
          action.evidence=manual();commitButtons();updateCanvas();
          if(wasContinue!==(action.type==='continue')) {targetField();destination.querySelector('select')?.focus();}
        },{choices:[['','选择目标步骤'],...choices]}));
        if(step.kind==='step' && action.type==='continue' && factNames.size) destination.append(recordedFacts(action,factNames));
      }
      fieldGrid.append(field('按钮文案',action.label,v=>{action.label=v;updateExternalLink();commitButtons();updateCanvas();}),
        field('点击动作',['continue','resolved'].includes(action.type)?'continue':action.type,type=>{
          action.type=type;
          row.dataset.actionType=type;
          delete action.target;
          delete action.sets;
          delete action.sku;delete action.url;
          if (editorOptions.stepButtons && !serviceDestinations && type!=='store') fieldGrid.querySelector('option[value="store"]')?.remove();
          action.evidence=manual();commitButtons();targetField();updateCanvas();
        },{choices:[['continue','跳转到步骤'],['ticket','提交工单'],
          ...(serviceDestinations || !editorOptions.stepButtons || action.type==='store'?[['store','查找门店']]:[]),
          ...(editorOptions.businessRules || action.type==='purchase'?[['purchase','购买工具或配件']]:[])]}),destination);
      targetField();
      if(action.evidence===null) fieldGrid.append(evidenceReview(action,'步骤 '+step.id+' 按钮 '+action.id+' 的依据待核对'));
      row.append(fieldGrid,button('移除按钮',()=>{
        actions.splice(index,1);commitButtons();drawStep(step);updateCanvas();
        const near=detail.querySelectorAll('.de-action')[Math.min(index,actions.length-1)];
        (near?.querySelector('input') || detail.querySelector('.de-add-action'))?.focus();
      },'de-link de-remove-action'));
      section.append(row);
    }
    if (!actions.length) section.append(text('p',step.kind==='complete'?'车主到达这里即完成排障。':'这个步骤还没有按钮。','de-hint'));
    detail.append(section);
  }

  function setLanguageHint(locale) {
    languageHint.textContent=locale==='zh' || locale==='en'?'发布后将显示在对应语种的适用系列下。':'站点的系列目录目前提供英文和中文。';
  }
  function draw() {
    const locale=serviceTools?.articleLocale(graph) || 'und';
    const codes=[...new Set(['en','zh',...(originalLanguage==='und'?[]:[originalLanguage]),locale])];
    languageSelect.replaceChildren(...codes.map(code=>{
      const option=new Option(serviceTools?.articleLanguageLabel?.(code) || code,code);
      option.disabled=code==='und';return option;
    }));
    languageSelect.value=locale;
    setLanguageHint(locale);
    canvas.update(graph,selected);drawSettings();
    drawStep(graph.steps.find(s=>s.id===selected));sync();
  }
  async function persist() {
    if (!editable || !dirty || busy) return;
    if (!graph.title?.trim() || graph.steps.some(s=>!s.title?.trim())) { status.textContent='请填写流程名称和每个步骤的名称。'; return; }
    const ids=new Set(graph.steps.map(s=>s.id));
    for (const step of graph.steps) for (const [index,action] of (step.actions || []).entries()) {
      if (!action.label?.trim() || (['continue','resolved'].includes(action.type) && !ids.has(action.target))) {
        selected=step.id;switchTab(false);draw();canvas.focusStep(selected);
        status.textContent='请补全“'+step.title+'”中按钮 '+(index+1)+' 的文案和去向。';
        const row=detail.querySelectorAll('.de-action')[index];
        if(row)row.open=true;
        const invalidField=action.label?.trim() ? row?.querySelectorAll('select')[1] : row?.querySelector('input');
        invalidField?.focus();
        return;
      }
    }
    busy=true;sync();workspace.inert=true;settings.inert=true;
    try {
      const changes=structuredClone(graph);
      if(editingPublished) changes.customTitle=graph.customTitle===true;
      draft=await onSave(changes);
      graph=structuredClone(draft.graph);dirty=false;
      if(titleInput) titleInput.value=graph.title;
      descriptionField.value=graph.description || '';
      status.textContent='修改已保存';
      draw();
    } catch(e) {
      status.textContent=e.message || '保存失败，请稍后重试';
      if(e.status===409) status.append('。可先导出当前修改，再刷新核对最新版本。');
    }
    finally {busy=false;workspace.inert=false;settings.inert=false;sync();}
  }
  async function savedAction(next) {
    if(!next || busy)return;
    if(dirty)await persist();
    if(dirty)return;
    try{await next(draft);}catch(e){status.textContent=e.message || '操作失败，请稍后重试';}
  }
  draw();
  return {reviewFields:settings,isDirty:()=>dirty,updateKnowledgeTitle(value) {
    if(!draft.titleKnowledgeId || graph.customTitle || !value || value===graph.title)return;
    graph.title=value;draft.graph.title=value;
    const input=titleInput || settings.querySelector('#de-knowledge-title');
    if(input)input.value=value;
    sync();
  },async saveChanges() {
    if (busy) throw new Error('正在保存草稿，请稍后再试。');
    if (dirty) await persist();
    if (dirty) throw new Error(status.textContent || '草稿保存失败，请稍后重试。');
  },destroy:()=>{cancelAnimationFrame(frame);canvas.destroy();}};
}
