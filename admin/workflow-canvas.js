const types = {
  start: {name:'输入', detail:'知识全文与媒体', description:'读取本次选定的知识修订，保留原文段落、图片、视频和来源编号。'},
  condition: {name:'条件分支', detail:'按原文特征选择路径', description:'根据知识内容选择一条路径继续执行。'},
  instruction: {name:'提示词', detail:'追加生成要求', description:'经过本节点时，按执行顺序将此要求加入本次模型指令。'},
  generate: {name:'大模型', detail:'全文生成', description:'模型接收知识全文与本次路径上的补充提示词，一次生成步骤、按钮和分支。'},
  validate: {name:'校验', detail:'引用、步骤与分支', description:'系统整理来源、媒体及安全提示，并校验步骤和按钮路径。校验通过后进入草稿输出。'},
  output: {name:'输出', detail:'可编辑草稿', description:'将生成结果保存为可视化排障流草稿，供编辑和发布。'}
};
const conditionNames = {hasImage:'原文包含图片',hasVideo:'原文包含视频',isEnglish:'原文为英文',isChinese:'原文为中文'};
const symbols = {
  start:'<path d="M4 4h6l2 2h8v14H4z"/><path d="M8 11h8m-8 4h5"/>',
  condition:'<path d="m12 3 4.5 4.5L12 12 7.5 7.5zM12 12v2m0 0H5v5m7-5h7v5"/><path d="m3 17 2 2 2-2m10 0 2 2 2-2"/>',
  instruction:'<path d="M4 4h16v12H9l-5 4zM8 8h8m-8 4h5"/>',
  generate:'<rect x="6" y="6" width="12" height="12" rx="3"/><rect x="9" y="9" width="6" height="6" rx="1"/><path d="M9 3v3m6-3v3m-6 12v3m6-3v3M3 9h3m-3 6h3m12-6h3m-3 6h3"/>',
  validate:'<path d="m12 3 8 3v5c0 5-4 8-8 10-4-2-8-5-8-10V6z"/><path d="m8.5 11.5 2.5 2.5 4.5-5"/>',
  output:'<path d="M14 3H5v18h14V8zM14 3v6h5M8 13h8m-8 4h5"/>',
  plus:'<path d="M12 5v14M5 12h14"/>',minus:'<path d="M5 12h14"/>',
  fit:'<path d="M9 4H4v5m11-5h5v5M4 15v5h5m11-5v5h-5"/>',
  preview:'<path d="m8 4 12 8-12 8z"/>',save:'<path d="m5 12 4 4L19 6"/>'
};
const icons = name => '<svg class="wf-icon" viewBox="0 0 24 24" focusable="false" aria-hidden="true">'+symbols[name]+'</svg>';
const width=208, height=88, padding=32;
const ports = n => n.type==='condition'?['true','false']:n.type==='output'?[]:['next'];
const portLabel = port => ({next:'下一节点',true:'条件成立',false:'条件不成立'})[port];
const optional = node => ['instruction','condition'].includes(node.type);
const customTarget = node => optional(node)||node.type==='generate';
const clone = value => structuredClone(value);
function tag(name,cls,text) {
  const item=document.createElement(name);
  if(cls)item.className=cls;
  if(text!==undefined)item.textContent=text;
  return item;
}
function button(label,cls,click,iconName) {
  const b=tag('button',cls);b.type='button';
  if(iconName)b.innerHTML=icons(iconName);
  if(label)b.append(document.createTextNode(label));
  b.onclick=click;return b;
}
function field(label,input) {
  const wrap=tag('label','wf-field');
  wrap.append(tag('span','',label),input);return wrap;
}
function select(options,current) {
  const input=tag('select');
  for(const [value,text] of options)input.append(new Option(text,value,false,value===current));
  return input;
}
function visited(graph,from,stop) {
  const found=new Set(),queue=[from];
  while(queue.length){
    const id=queue.pop();
    if(found.has(id))continue;
    found.add(id);
    if(id!==stop)queue.push(...graph.edges.filter(e=>e.from===id).map(e=>e.to));
  }
  return found;
}
function traceBox(graph) {
  return {w:Math.max(1,...graph.nodes.map(n=>n.x+width))+padding,h:Math.max(1,...graph.nodes.map(n=>n.y+height))+padding};
}
function sidePoint(n,side,offset=0) {
  const centerX=n.x+width/2,centerY=n.y+height/2;
  if(side==='right')return {x:n.x+width,y:centerY+offset,dx:1,dy:0};
  if(side==='left')return {x:n.x,y:centerY+offset,dx:-1,dy:0};
  if(side==='top')return {x:centerX+offset,y:n.y,dx:0,dy:-1};
  return {x:centerX+offset,y:n.y+height,dx:0,dy:1};
}
function ends(from,to,port) {
  const dx=to.x-from.x,dy=to.y-from.y;
  const horizontal=Math.abs(dx)/width>=Math.abs(dy)/height;
  const start=horizontal?(dx>=0?'right':'left'):(dy>=0?'bottom':'top');
  const end={right:'left',left:'right',bottom:'top',top:'bottom'}[start];
  const offset=port==='true'?-16:port==='false'?16:0;
  return [sidePoint(from,start,offset),sidePoint(to,end,offset/2)];
}
function svgTag(name,attrs) {
  const item=document.createElementNS('http://www.w3.org/2000/svg',name);
  for(const [key,value] of Object.entries(attrs))item.setAttribute(key,String(value));
  return item;
}
function insertPosition(graph,edge) {
  const from=graph.nodes.find(n=>n.id===edge.from),to=graph.nodes.find(n=>n.id===edge.to);
  let x=Math.round((from.x+to.x)/2),y=Math.round((from.y+to.y)/2);
  const overlaps=()=>graph.nodes.some(n=>Math.abs(n.x-x)<width+20&&Math.abs(n.y-y)<height+20);
  if(!overlaps())return {x,y};
  // Make room along the selected edge when it runs horizontally or vertically.
  const horizontal=Math.abs(from.y-to.y)<height/2&&Math.abs(from.x-to.x)>=width;
  const vertical=Math.abs(from.x-to.x)<width/2&&Math.abs(from.y-to.y)>=height;
  if(horizontal||vertical){
    const axis=horizontal?'x':'y',step=horizontal?width+84:height+78;
    const threshold=Math.max(from[axis],to[axis]);
    const shifted=graph.nodes.filter(n=>n[axis]>=threshold);
    if(shifted.every(n=>n[axis]+step<=10000)){
      shifted.forEach(n=>{n[axis]+=step;});
      return horizontal?{x:threshold,y:from.y}:{x:from.x,y:threshold};
    }
  }
  // Diagonal or tightly packed manual layouts keep their positions.
  x=Math.min(9700,Math.max(24,x));y=Math.min(9800,Math.max(24,y));
  for(let i=0;i<40&&overlaps();i++)y=(y+height+36)%9800;
  return {x,y};
}

export function renderWorkflowCanvas(host,initial,{api,canManage=false,onDirty,onPreview,dateText}={}) {
  let data=initial,graph=clone(data.graph),saved=JSON.stringify(graph);
  let selected=graph.nodes.find(n=>n.type==='generate').id,zoom=1,busy=false,disposed=false,conflict=false;
  let connecting=null,drag=null,wasDragged=false,dialog=null;
  const dirty=()=>JSON.stringify(graph)!==saved;
  const editable=()=>canManage&&!busy;
  const active=()=>graph.nodes.find(n=>n.id===selected);
  const root=tag('section','wf-workbench');
  root.innerHTML='<div class="wf-toolbar"><div class="wf-version-info"><span class="wf-status-dot"></span><strong data-wf-version></strong><span data-wf-dirty></span></div><div class="wf-actions" data-wf-actions></div></div>'+
    '<p class="wf-message" role="status" aria-live="polite" hidden></p>'+
    '<div class="wf-workspace"><section class="wf-canvas-region" aria-label="编排画布"><div class="wf-canvas-head"><div><strong>流程画布</strong><span data-wf-count></span></div><div class="wf-zoom"></div></div>'+
    '<div class="wf-scroll" data-wf-canvas tabindex="0" aria-label="流程画布，可滚动"><div class="wf-frame"><div class="wf-plane"></div></div></div></section>'+
    '<aside class="wf-inspector" data-wf-inspector aria-label="节点配置"></aside></div><details class="wf-run"><summary>最近一次生成</summary><div class="wf-run-body"></div></details>';
  host.replaceChildren(root);
  const get=s=>root.querySelector(s);
  const viewport=get('[data-wf-canvas]'),plane=get('.wf-plane'),frame=get('.wf-frame'),inspector=get('.wf-inspector');
  const msg=get('.wf-message'),actions=get('[data-wf-actions]');
  const save=button('保存并启用','primary wf-btn',saveWorkflow,'save');save.dataset.wfSave='';
  const add=button('添加节点','secondary wf-btn',()=>addDialog(),'plus');add.dataset.wfAdd='';
  const preview=button('试走编排','secondary wf-btn',()=>onPreview?.(clone(graph)),'preview');preview.dataset.wfPreview='';
  const reload=button('加载最新版本','secondary wf-btn',reloadWorkflow);reload.hidden=true;
  if(canManage)actions.append(reload,add);
  if(onPreview)actions.append(preview);
  if(canManage)actions.append(save);
  const zoomBox=get('.wf-zoom'),zoomText=tag('output','wf-zoom-value');
  const zoomButton=(label,icon,click)=>{
    const b=button('', 'wf-tool',click,icon);b.setAttribute('aria-label',label);b.title=label;return b;
  };
  const smaller=zoomButton('缩小画布','minus',()=>setZoom(zoom-.1)),larger=zoomButton('放大画布','plus',()=>setZoom(zoom+.1));
  zoomBox.append(smaller,zoomText,larger,zoomButton('适应画布','fit',fit));
  function message(text='',error=false){
    msg.textContent=text;msg.hidden=!text;msg.classList.toggle('wf-error',error);
  }
  function modified() {
    const changed=dirty();
    get('[data-wf-version]').textContent='生效版本 V'+data.revision;
    get('[data-wf-dirty]').textContent=changed?'有未保存的修改':canManage?'':'只读';
    get('[data-wf-count]').textContent=graph.nodes.length+' 个节点';
    save.disabled=busy||!changed||conflict;add.disabled=busy||graph.nodes.length>=32;
    reload.hidden=!conflict;reload.disabled=busy;preview.disabled=busy;
    root.classList.toggle('wf-locked',busy);
    onDirty?.(changed);
  }
  function scale() {
    const bounds=traceBox(graph);
    frame.style.width=(bounds.w*zoom)+'px';frame.style.height=(bounds.h*zoom)+'px';
    plane.style.width=bounds.w+'px';plane.style.height=bounds.h+'px';
    plane.style.transform='scale('+zoom+')';
    zoomText.textContent=Math.round(zoom*100)+'%';smaller.disabled=zoom<=.25;larger.disabled=zoom>=1.75;
  }
  function setZoom(z){
    zoom=Math.min(1.75,Math.max(.25,Math.round(z*100)/100));scale();
  }
  function fit() {
    const bounds=traceBox(graph);
    setZoom(Math.min(1,(viewport.clientWidth-4)/bounds.w,(viewport.clientHeight-4)/bounds.h));viewport.scrollTo(0,0);
  }
  function canLink(from,to) {
    const target=graph.nodes.find(n=>n.id===to);
    return target&&customTarget(target)&&!visited(graph,to).has(from);
  }
  function connect(from,port,to) {
    if(!editable())return;
    if(!canLink(from,to)){message('此节点无法作为目标。请选择生成节点之前的节点或生成节点，并避免循环。',true);return;}
    const edge=graph.edges.find(e=>e.from===from&&e.port===port);
    if(edge)edge.to=to;else graph.edges.push({from,port,to});
    connecting=null;message();refresh();
  }
  function choose(id) {
    if(connecting){connect(connecting.id,connecting.port,id);return;}
    selected=id;draw();renderInspector();focusNode(id);
  }
  function draw() {
    plane.replaceChildren();scale();
    const svg=svgTag('svg',{class:'wf-edges','aria-hidden':true,width:'100%',height:'100%'});
    const defs=svgTag('defs',{});
    for(const [id,color] of [['flow','#717784'],['active','#ad3229']]){
      const marker=svgTag('marker',{id:'wf-arrow-'+id,viewBox:'0 0 10 10',refX:8,refY:5,markerWidth:7,markerHeight:7,orient:'auto'});
      marker.append(svgTag('path',{d:'M1 1 9 5 1 9Z',fill:color}));defs.append(marker);
    }
    svg.append(defs);plane.append(svg);
    const controls=[];
    const byId=new Map(graph.nodes.map(n=>[n.id,n]));
    for(const e of graph.edges){
      const from=byId.get(e.from),to=byId.get(e.to);if(!from||!to)continue;
      const [a,b]=ends(from,to,e.port);
      const gap=Math.min(110,Math.max(20,Math.hypot(a.x-b.x,a.y-b.y)*.48));
      const x=b.x+b.dx*4,y=b.y+b.dy*4;
      const d='M '+a.x+' '+a.y+' C '+(a.x+a.dx*gap)+' '+(a.y+a.dy*gap)+' '+(x+b.dx*gap)+' '+(y+b.dy*gap)+' '+x+' '+y;
      const emphasis=from.id===selected;
      svg.append(svgTag('path',{d,fill:'none',stroke:emphasis?'#ad3229':'#717784','stroke-width':1.6,'marker-end':'url(#wf-arrow-'+(emphasis?'active':'flow')+')'}));
      if(e.port!=='next'){
        const label=svgTag('text',{x:a.x+a.dx*18+(a.dx===0?8:0),y:a.y+a.dy*15-5,'text-anchor':a.dx<0?'end':'start',class:'wf-edge-label'});
        label.textContent=e.port==='true'?'是':'否';svg.append(label);
      }
      const wiring=editable()&&(from.type==='start'||optional(from));
      const port=wiring?button('','wf-port',()=>{
        if(!editable())return;
        if(connecting?.id===from.id&&connecting.port===e.port){connecting=null;message();}
        else{selected=from.id;connecting={id:from.id,port:e.port};message('选择「'+from.label+'」的'+portLabel(e.port)+'要连接的节点，按 Esc 取消。');}
        draw();renderInspector();
      }):tag('span','wf-port wf-fixed-port');
      if(wiring){
        const name='连接「'+from.label+'」的'+portLabel(e.port);port.title=name;port.setAttribute('aria-label',name);
      }
      port.style.left=a.x+'px';port.style.top=a.y+'px';controls.push(port);
    }
    for(const n of graph.nodes){
      const b=button('','wf-node wf-'+n.type,()=>{if(wasDragged){wasDragged=false;return;}choose(n.id);});
      b.dataset.wfNode=n.id;b.style.left=n.x+'px';b.style.top=n.y+'px';
      b.classList.toggle('wf-readonly',!editable());
      b.classList.toggle('wf-selected',selected===n.id);
      b.setAttribute('aria-pressed',String(n.id===selected));
      if(connecting&&canLink(connecting.id,n.id))b.classList.add('wf-target');
      const top=tag('span','wf-node-top');const glyph=tag('span','wf-glyph');glyph.innerHTML=icons(n.type);
      top.append(glyph,tag('span','wf-node-kind',types[n.type].name));
      const title=tag('strong','wf-node-title',n.label||'未命名节点');title.title=n.label;
      const summary=n.type==='condition'?conditionNames[n.config.test]:n.type==='instruction'?n.config.text||'待填写补充要求':n.type==='generate'?data.model||types[n.type].detail:types[n.type].detail;
      const caption=tag('span','wf-node-caption',summary);
      b.append(top,title,caption);plane.append(b);
      b.onkeydown=ev=>{
        if(!editable()||connecting||!['ArrowLeft','ArrowRight','ArrowUp','ArrowDown'].includes(ev.key))return;
        ev.preventDefault();selected=n.id;
        const delta=ev.shiftKey?40:8;
        n.x=Math.max(0,Math.min(10000,n.x+({ArrowLeft:-delta,ArrowRight:delta}[ev.key]||0)));
        n.y=Math.max(0,Math.min(10000,n.y+({ArrowUp:-delta,ArrowDown:delta}[ev.key]||0)));
        refresh();focusNode(n.id);
      };
      b.onpointerdown=ev=>{
        if(!editable()||connecting||ev.button!==0)return;
        drag={id:n.id,pointer:ev.pointerId,x:ev.clientX,y:ev.clientY,left:n.x,top:n.y,moved:false};
        wasDragged=false;
      };
    }
    plane.append(...controls);
  }
  function focusNode(id){[...plane.querySelectorAll('[data-wf-node]')].find(b=>b.dataset.wfNode===id)?.focus({preventScroll:true});}
  function move(ev){
    if(!drag||drag.pointer!==ev.pointerId||!editable())return;
    const dx=(ev.clientX-drag.x)/zoom,dy=(ev.clientY-drag.y)/zoom;
    if(!drag.moved&&Math.abs(dx)+Math.abs(dy)<5)return;
    ev.preventDefault();drag.moved=true;selected=drag.id;
    const n=active();
    n.x=Math.max(0,Math.min(10000,Math.round(drag.left+dx)));
    n.y=Math.max(0,Math.min(10000,Math.round(drag.top+dy)));
    draw();
  }
  function endMove(ev){
    if(!drag||ev.pointerId!==drag.pointer)return;
    wasDragged=drag.moved;drag=null;
    if(wasDragged){modified();renderInspector();focusNode(selected);queueMicrotask(()=>{wasDragged=false;});}
  }
  window.addEventListener('pointermove',move,{passive:false});
  window.addEventListener('pointerup',endMove);window.addEventListener('pointercancel',endMove);
  root.onkeydown=ev=>{if(ev.key==='Escape'&&connecting){connecting=null;message();draw();focusNode(selected);}};

  function renderInspector() {
    const n=active();if(!n)return;
    const head=tag('div','wf-inspector-head');
    const glyph=tag('span','wf-glyph wf-'+n.type);glyph.innerHTML=icons(n.type);
    head.append(tag('h2','','节点配置'),glyph);
    const body=tag('div','wf-inspector-body');
    const intro=tag('div','wf-node-info');
    intro.append(tag('strong','',types[n.type].name),tag('p','',types[n.type].description));
    body.append(intro);
    const name=tag('input');name.type='text';name.maxLength=80;name.value=n.label;name.readOnly=!editable();
    name.oninput=()=>{
      n.label=name.value;modified();draw();
      const selectedOption=body.querySelector('.wf-current-node option:checked');if(selectedOption)selectedOption.textContent=n.label;
    };
    body.append(field('节点名称',name));
    if(n.type==='instruction'){
      const input=tag('textarea');input.rows=5;input.maxLength=2000;input.value=n.config.text;input.readOnly=!editable();
      input.placeholder='输入本节点要补充给模型的要求';input.oninput=()=>{n.config.text=input.value;modified();draw();};
      body.append(field('补充提示词',input));
    }else if(n.type==='condition'){
      const test=select(Object.entries(conditionNames),n.config.test);test.disabled=!editable();
      test.onchange=()=>{n.config.test=test.value;modified();draw();};
      body.append(field('判断条件',test));
    }else if(n.type==='generate'){
      const facts=tag('dl','wf-facts');
      for(const [k,v] of [['当前模型',data.model||'智谱 GLM'],['调用次数',(data.modelCallsPerGeneration??1)+' 次 / 生成'],['输出格式',data.structuredOutput||'JSON'],['提示词版本',data.templateVersion]])facts.append(tag('dt','',k),tag('dd','',v||'—'));
      const system=tag('details','wf-instructions');system.append(tag('summary','','查看基础提示词'),tag('pre','',data.prompt));
      body.append(facts,system);
    }
    if(ports(n).length){
      const links=tag('section','wf-inspector-section');
      links.append(tag('h3','','输出连接'));
      for(const port of ports(n)){
        const e=graph.edges.find(e=>e.from===n.id&&e.port===port);
        const flexible=n.type==='start'||optional(n);
        if(flexible&&editable()){
          const candidates=graph.nodes.filter(t=>canLink(n.id,t.id));
          const target=select(candidates.map(t=>[t.id,t.label]),e?.to);
          target.dataset.wfTarget=port;
          target.onchange=()=>connect(n.id,port,target.value);
          links.append(field(portLabel(port),target));
        }else{
          const next=graph.nodes.find(t=>t.id===e?.to);
          const line=tag('div','wf-fixed-link');
          line.append(tag('span','',portLabel(port)),tag('strong','',next?.label||'未连接'));links.append(line);
        }
      }
      body.append(links);
    }
    if(optional(n)&&editable()){
      const asideActions=tag('div','wf-actions wf-aside-actions');
      asideActions.append(button('删除节点','wf-text-btn',()=>removeDialog(n)));
      body.append(asideActions);
    }
    const jump=select(graph.nodes.map(t=>[t.id,t.label]),n.id);jump.className='wf-current-node';
    jump.onchange=()=>{selected=jump.value;connecting=null;message();refresh();focusNode(selected);scrollToNode();};
    const jumpWrap=field('定位节点',jump);jumpWrap.classList.add('wf-jump');
    inspector.replaceChildren(head,body,jumpWrap);
  }
  function scrollToNode() {
    const n=active(),left=n.x*zoom,top=n.y*zoom,right=(n.x+width)*zoom,bottom=(n.y+height)*zoom;
    if(left<viewport.scrollLeft||right>viewport.scrollLeft+viewport.clientWidth)viewport.scrollLeft=Math.max(0,left-32);
    if(top<viewport.scrollTop||bottom>viewport.scrollTop+viewport.clientHeight)viewport.scrollTop=Math.max(0,top-32);
  }
  function renderRun() {
    const run=get('.wf-run-body'),last=data.lastRun;
    if(!last){run.replaceChildren(tag('p','wf-caption','暂无成功的 GLM 生成记录。'));return;}
    const facts=tag('dl','wf-facts');
    const checks=last.documentChecks;
    for(const [title,value] of [
      ['生成时间',last.createdAt&&(dateText?dateText(last.createdAt):new Date(last.createdAt).toLocaleString())],
      ['模型',last.model],['提示词版本',last.templateVersion],['编排版本',last.workflowRevision?'V'+last.workflowRevision:'无版本记录'],
      ['耗时',last.elapsedMs!=null?(last.elapsedMs/1000).toFixed(1)+' 秒':'—'],
      ['输入范围',last.inputMode==='full-document'?'知识全文':'历史选定片段'],
      ['输入规模',(last.inputBlocks??'—')+' 段 · '+(last.inputCharacters??'—')+' 字符'],
      ['来源核对',checks?checks.confirmations+' 项确认 · '+checks.media+' 项媒体 · '+checks.pathWarnings+' 项路径提醒':'无记录'],
      ['生成结果',(last.stepCount??'—')+' 个步骤 · '+(last.buttonCount??'—')+' 个按钮 · '+(last.gapCount??'—')+' 项待核对']
    ])facts.append(tag('dt','',title),tag('dd','',value||'—'));
    run.replaceChildren(facts);
    if(last.workflowPath?.length){
      const path=tag('ol','wf-trace');
      for(const item of last.workflowPath){
        const suffix=item.port==='true'?'（是）':item.port==='false'?'（否）':'';
        path.append(tag('li','',(item.label||item.type)+suffix));
      }
      run.append(tag('strong','','执行路径'),path);
    }
    if(last.draftId){const a=tag('a','wf-run-link','查看生成草稿');a.href='#draft/'+encodeURIComponent(last.draftId);run.append(a);}
  }
  function refresh() {modified();draw();renderInspector();}
  function editorDialog(title) {
    dialog?.close();
    const d=tag('dialog','wf-dialog');d.setAttribute('aria-label',title);
    d.append(tag('h2','',title));root.append(d);dialog=d;
    d.addEventListener('close',()=>{d.remove();if(dialog===d)dialog=null;},{once:true});
    return d;
  }
  function dialogActions(d,label,action) {
    const footer=tag('div','wf-actions wf-dialog-actions');
    footer.append(button('取消','secondary wf-btn',()=>d.close()),button(label,'primary wf-btn',action));
    d.append(footer);d.showModal();
  }
  function addDialog() {
    if(!editable()||graph.nodes.length>=32)return;
    const d=editorDialog('添加节点');
    const choices=tag('div','wf-type-choices');
    let kind='instruction';
    for(const type of ['instruction','condition']){
      const input=tag('input');input.type='radio';input.name='wf-add-type';input.value=type;input.checked=type===kind;
      const label=tag('label','wf-type-choice wf-'+type),glyph=tag('span','wf-glyph');glyph.innerHTML=icons(type);
      label.append(input,glyph,tag('strong','',types[type].name));
      input.onchange=()=>kind=type;choices.append(label);
    }
    d.append(choices);
    const eligible=graph.edges.filter(e=>customTarget(graph.nodes.find(n=>n.id===e.to)));
    const titles=new Map(graph.nodes.map(n=>[n.id,n.label]));
    const matches=eligible.findIndex(e=>e.from===selected);
    const generation=graph.nodes.find(n=>n.type==='generate').id;
    const index=matches>=0?matches:Math.max(0,eligible.findIndex(e=>e.to===generation));
    const place=select(eligible.map((e,i)=>[String(i),titles.get(e.from)+(e.port==='next'?'':'（'+portLabel(e.port)+'）')+' → '+titles.get(e.to)]),String(index));
    place.dataset.wfInsertAt='';d.append(field('插入到连接',place));
    dialogActions(d,'添加',()=>{
      const edge=eligible[Number(place.value)];if(!edge)return;
      const id=kind+'_'+crypto.randomUUID().slice(0,12);
      const config=kind==='instruction'?{text:''}:{test:'hasImage'};
      const n={id,type:kind,label:kind==='instruction'?'补充提示词':'原文条件判断',...insertPosition(graph,edge),config};
      graph.nodes.push(n);
      const original=edge.to;edge.to=id;
      for(const port of ports(n))graph.edges.push({from:id,port,to:original});
      selected=id;connecting=null;message();d.close();refresh();scrollToNode();
      const edit=inspector.querySelector(kind==='instruction'?'textarea':'select');edit?.focus({preventScroll:true});
    });
  }
  function removeDialog(n) {
    const d=editorDialog('删除节点');
    const outgoing=graph.edges.filter(e=>e.from===n.id);
    const destinations=[...new Set(outgoing.map(e=>e.to))];
    const replacement=select(destinations.map(id=>[id,graph.nodes.find(t=>t.id===id)?.label||id]),destinations[0]);
    d.append(tag('p','wf-caption','删除「'+n.label+'」后，上游节点将连接到下游节点。'));
    if(destinations.length>1)d.append(field('删除后连接至',replacement));
    const changes=()=>{
      const edges=graph.edges.filter(e=>e.from!==n.id).map(e=>e.to===n.id?{...e,to:replacement.value}:e);
      const start=graph.nodes.find(t=>t.type==='start').id;
      const before=visited(graph,start),after=visited({edges},start);
      const removed=graph.nodes.filter(t=>t.id===n.id||(optional(t)&&before.has(t.id)&&!after.has(t.id)));
      const ids=new Set(removed.map(t=>t.id));
      return {removed,nodes:graph.nodes.filter(t=>!ids.has(t.id)),edges:edges.filter(e=>!ids.has(e.from)&&!ids.has(e.to))};
    };
    const effects=tag('p','wf-caption');d.append(effects);
    const update=()=>{
      const orphans=changes().removed.filter(t=>t.id!==n.id);
      effects.textContent=orphans.length?'以下节点将随此分支删除：'+orphans.map(t=>t.label).join('、'):'';
    };
    replacement.onchange=update;update();
    dialogActions(d,'确认删除',()=>{
      const result=changes();graph.nodes=result.nodes;graph.edges=result.edges;
      selected=replacement.value||graph.nodes[0].id;connecting=null;message();d.close();refresh();scrollToNode();
    });
  }
  async function saveWorkflow() {
    if(!editable()||conflict||!dirty())return;
    for(const n of graph.nodes){
      const missing=!n.label.trim()?'节点名称':n.type==='instruction'&&!n.config.text.trim()?'补充提示词':'';
      if(missing){
        selected=n.id;refresh();scrollToNode();message('请填写「'+(n.label||types[n.type].name)+'」的'+missing+'。',true);
        inspector.querySelector(missing==='节点名称'?'input':'textarea')?.focus();return;
      }
    }
    const start=graph.nodes.find(n=>n.type==='start');
    const connected=visited(graph,start.id),unreachable=graph.nodes.find(n=>!connected.has(n.id));
    if(unreachable){selected=unreachable.id;refresh();scrollToNode();message('「'+unreachable.label+'」未接入执行路径。请连接此节点或删除它。',true);return;}
    busy=true;connecting=null;message('正在保存编排…');refresh();
    try{
      const result=await api('/workflow','POST',{revision:data.revision,graph:clone(graph)});
      if(disposed)return;
      adopt(result);message('编排 V'+data.revision+' 已启用，下一次 GLM 生成将使用此版本。');
    }catch(e){
      if(!disposed){
        conflict=e.status===409;
        message(conflict?'其他管理员已更新编排。当前修改已保留，可加载最新版本后重编。':(e.message||'保存编排失败。'),true);
      }
    }finally{
      busy=false;if(!disposed)refresh();
    }
  }
  function adopt(result) {
    data=result;graph=clone(result.graph);saved=JSON.stringify(graph);conflict=false;
    if(!graph.nodes.some(n=>n.id===selected))selected=graph.nodes.find(n=>n.type==='generate').id;
    renderRun();
  }
  async function reloadWorkflow(){
    if(busy||!window.confirm('加载最新生效版本将替换当前画布。确定放弃本页未保存的修改？'))return;
    busy=true;refresh();
    try{const result=await api('/workflow');if(!disposed){adopt(result);message('已加载最新生效版本。');}}
    catch(e){if(!disposed)message(e.message||'加载失败，请重试。',true);}
    finally{busy=false;if(!disposed)refresh();}
  }
  renderRun();refresh();
  const initialLayout=requestAnimationFrame(()=>{
    if(disposed)return;
    if(viewport.clientWidth>600)fit();
    else scrollToNode();
  });
  return {isDirty:dirty,isSaving:()=>busy,getGraph:()=>clone(graph),dispose(){
    disposed=true;cancelAnimationFrame(initialLayout);dialog?.close();drag=null;
    window.removeEventListener('pointermove',move);window.removeEventListener('pointerup',endMove);window.removeEventListener('pointercancel',endMove);
    root.remove();
  }};
}
