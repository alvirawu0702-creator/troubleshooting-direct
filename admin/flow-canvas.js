const CARD_WIDTH = 184;
const CARD_HEIGHT = 78;
const COLUMN_GAP = 46;
const MARGIN = 30;
const SVG_NS = 'http://www.w3.org/2000/svg';

function svg(tag, attributes = {}, content) {
  const element = document.createElementNS(SVG_NS, tag);
  for (const [name, value] of Object.entries(attributes)) element.setAttribute(name, value);
  if (content !== undefined) element.textContent = content;
  return element;
}

function clipped(value, maxWidth) {
  const chars = Array.from(String(value || '').trim());
  let width = 0;
  for (let i = 0; i < chars.length; i++) {
    const advance = chars[i].codePointAt(0) > 255 ? 1 : .61;
    if (width + advance > maxWidth) return {text:chars.slice(0,i).join(''), rest:chars.slice(i).join(''), width};
    width += advance;
  }
  return {text:chars.join(''), rest:'', width};
}

export function footerActions(step) {
  if (step.kind==='stop' && !step.customButtons && !step.actions?.length) return [
    {type:'ticket',label:'提交工单'},{type:'store',label:'查找门店'}
  ];
  return step.actions || [];
}

function collectGraph(graph) {
  const steps = graph.steps || [];
  const nodes = new Map(steps.map((step,index)=>[step.id,{
    key:step.id, step, number:index+1, title:step.title || '未命名步骤', outgoing:[], incoming:[], rank:0
  }]));
  const edges = [];
  for (const step of steps) {
    const from = nodes.get(step.id);
    for (const action of footerActions(step)) {
      if (action.type === 'purchase') continue;
      const toStep = action.type === 'continue' || action.type === 'resolved';
      let to = toStep ? nodes.get(action.target) : null;
      if (!to) {
        // Exit routes and unfinished branches stay visible without becoming editable steps.
        const title = ({ticket:'提交工单',store:'查找门店'})[action.type] || '待配置去向';
        const key = Symbol(title);
        const service=action.type==='ticket' || action.type==='store';
        const url=service?(action.url || graph.service?.[action.type]):undefined;
        to = {key,title,url,service,fromId:step.id,actionId:action.id,actionType:action.type,outgoing:[],incoming:[],rank:0};
        nodes.set(key,to);
      }
      const label = clipped(action.label || '未命名按钮',11);
      const edge = {from,to,label:label.text+(label.rest?'…':''),fullLabel:action.label || '未命名按钮',
        labelWidth:Math.ceil((label.width+(label.rest?1:0))*12)+16};
      from.outgoing.push(edge);
      to.incoming.push(edge);
      edges.push(edge);
    }
  }
  return {nodes,edges};
}

// Keep the outcomes of a decision on the next visible level, even when other
// paths converge on one of them later. Cross-level links use the outside lanes.
function assignRanks(nodes,entry) {
  let firstRank=0,sequence=0;
  for (const root of [nodes.get(entry),...nodes.values()]) {
    if (!root || root.order!==undefined)continue;
    const queue=[root];root.rank=firstRank;root.order=sequence++;
    for(let i=0;i<queue.length;i++){
      const node=queue[i];
      for(const edge of node.outgoing){
        if(edge.to.order===undefined){
          edge.to.rank=node.rank+1;edge.to.order=sequence++;queue.push(edge.to);
        }else if(edge.to.rank<=node.rank)edge.feedback=true;
      }
    }
    firstRank=queue.at(-1).rank+1;
  }
}

function allocateTrack(tracks,left,right) {
  let level = tracks.findIndex(slots=>slots.every(slot=>right+9<slot.left || left>slot.right+9));
  if (level === -1) { level = tracks.length; tracks.push([]); }
  tracks[level].push({left,right});
  return level;
}

function portX(node,index,count) {
  return node.x+CARD_WIDTH/2 + (index-(count-1)/2)*Math.min(25,(CARD_WIDTH-34)/count);
}

export function layoutFlow(graph) {
  const {nodes,edges} = collectGraph(graph);
  assignRanks(nodes,graph.entry);
  const levels = [];
  for (const node of nodes.values()) (levels[node.rank] ??= []).push(node);
  const columns = Math.max(1,...levels.map(row=>row.length));
  const rowWidth = columns*CARD_WIDTH+(columns-1)*COLUMN_GAP;
  for (const row of levels) {
    // Keep children in their parents' left–right order, including merges.
    const centers = new Map(row.map(node=>{
      const parents = node.incoming.filter(edge=>!edge.feedback && edge.from.x!==undefined);
      return [node,parents.length ? parents.reduce((sum,e)=>sum+e.from.x,0)/parents.length : rowWidth/2];
    }));
    row.sort((a,b)=>centers.get(a)-centers.get(b)||a.order-b.order);
    row.forEach((node,index)=>{node.x=MARGIN+((columns-row.length)/2+index)*(CARD_WIDTH+COLUMN_GAP);});
  }
  for (const node of nodes.values()) {
    [...node.outgoing].sort((a,b)=>a.to.x-b.to.x).forEach((edge,i)=>{edge.startX=portX(node,i,node.outgoing.length);});
    [...node.incoming].sort((a,b)=>a.from.x-b.from.x).forEach((edge,i)=>{edge.endX=portX(node,i,node.incoming.length);});
  }
  const bands = new Map();
  const band = rank => {
    if (!bands.has(rank)) bands.set(rank,[]);
    return bands.get(rank);
  };
  const returnLanes = [];
  for (const edge of edges) {
    const {from,to,startX,endX} = edge;
    const detour = edge.feedback || to.rank !== from.rank+1;
    if (detour) {
      let lane=returnLanes.findIndex(intervals=>intervals.every(([first,last])=>
        Math.max(from.rank,to.rank)<first || Math.min(from.rank,to.rank)>last));
      if (lane<0) {lane=returnLanes.length; returnLanes.push([]);}
      returnLanes[lane].push([Math.min(from.rank,to.rank),Math.max(from.rank,to.rank)]);
      edge.sideX = MARGIN+rowWidth+32+lane*18;
    }
    const turnX = edge.sideX ?? endX;
    edge.labelX = (startX+turnX)/2;
    const left = Math.min(startX,turnX,edge.labelX-edge.labelWidth/2);
    const right = Math.max(startX,turnX,edge.labelX+edge.labelWidth/2);
    edge.depart = allocateTrack(band(from.rank),left,right);
    if (detour) edge.arrive = allocateTrack(band(to.rank-1),Math.min(edge.sideX,endX),Math.max(edge.sideX,endX));
  }
  const bandTop = new Map();
  let y = MARGIN;
  if (bands.has(-1)) { bandTop.set(-1,y); y+=band(-1).length*25+18; }
  for (const [rank,row] of levels.entries()) {
    row.forEach(node=>{node.y=y;});
    y+=CARD_HEIGHT;
    bandTop.set(rank,y+21);
    y+=Math.max(1,band(rank).length)*25+24;
  }
  for (const edge of edges) {
    const {from,to,startX,endX,sideX} = edge;
    edge.labelY = bandTop.get(from.rank)+edge.depart*25;
    const endY = to.y+(to.step?0:17);
    let d='M '+startX+' '+(from.y+CARD_HEIGHT)+' V '+edge.labelY;
    if (sideX!==undefined) d+=' H '+sideX+' V '+(bandTop.get(to.rank-1)+edge.arrive*25);
    edge.d=d+' H '+endX+' V '+(endY-3);
  }
  return {nodes:levels.flat(),edges,width:rowWidth+MARGIN*2+(returnLanes.length?returnLanes.length*18+26:0),
    height:y+MARGIN-35};
}

function heading(node,entry) {
  if (!node.step) return node.title;
  const kind = node.step.kind==='complete' ? '排障完成' : node.step.kind==='stop' ? '停止' : node.step.kind==='resolved' ? '已解决' :
    (node.step.actor==='professional' || node.step.scope==='restricted') ? '专业步骤' : node.outgoing.length>1 ? '判断' : '步骤';
  return String(node.number).padStart(2,'0')+'  /  '+kind;
}

function nodeShape(node,entry) {
  const {x,y,title} = node;
  if (!node.step) {
    const exit=svg('g',{class:'fc-exit',...(node.service?{role:'button',tabindex:0,'data-owner-step':node.fromId,
      'data-action-id':node.actionId||'','data-action-type':node.actionType,'aria-label':'查看'+title+'按钮的地址'}:{})});
    if (node.service) exit.append(svg('title',{},'查看'+title+'按钮'+(node.url?' · '+node.url:'')));
    exit.append(svg('rect',{x:x+28,y:y+17,width:CARD_WIDTH-56,height:34,rx:17}),
      svg('text',{x:x+CARD_WIDTH/2,y:y+39,'text-anchor':'middle'},title));
    return exit;
  }
  const label = heading(node,entry);
  const group=svg('g',{class:'fc-step','data-step-id':node.key,tabindex:0,role:'button',
    'aria-label':label+'，'+title,'aria-pressed':'false'});
  const first=clipped(title,10), second=clipped(first.rest,9);
  const card=svg('rect',{class:'fc-card',x,y,width:CARD_WIDTH,height:CARD_HEIGHT,rx:9});
  const terminal=['stop','resolved','complete'].includes(node.step.kind);
  const indicator=svg('rect',{class:'fc-indicator'+(terminal?' fc-terminal':''),x:x+1,y:y+15,width:3,height:45,rx:1});
  group.append(svg('title',{},title),card,indicator,
    svg('text',{class:'fc-type',x:x+14,y:y+21},label),
    svg('text',{class:'fc-title',x:x+14,y:y+(first.rest?46:53)},first.text));
  if(node.key===entry) {
    group.setAttribute('aria-label','入口 · '+label+'，'+title);
    group.append(svg('rect',{class:'fc-entry-fill',x:x+CARD_WIDTH-48,y:y+8,width:36,height:19,rx:3}),
      svg('text',{class:'fc-entry-label',x:x+CARD_WIDTH-30,y:y+22,'text-anchor':'middle'},'入口'));
  }
  if (first.rest) group.append(svg('text',{class:'fc-title',x:x+14,y:y+66},second.text+(second.rest?'…':'')));
  return group;
}

function createButton(label,content,onClick) {
  const button=document.createElement('button');
  button.type='button';
  button.setAttribute('aria-label',label);
  button.title=label;
  button.textContent=content;
  button.addEventListener('click',onClick);
  return button;
}

export function createFlowCanvas(container,onSelect,addStep) {
  container.classList.add('fc');
  const bar=document.createElement('div');
  bar.className='fc-bar';
  const headingEl=document.createElement('h3');
  headingEl.textContent='流程画布';
  const controls=document.createElement('div');
  controls.className='fc-controls';
  const level=document.createElement('output');
  level.setAttribute('aria-label','画布缩放比例');
  const zoomStops=[.12,.25,.5,.65,.8,1,1.25,1.5,2];
  const minus=createButton('缩小画布','−',()=>setZoom(zoomStops.filter(n=>n<scale-.001).at(-1) ?? scale));
  const plus=createButton('放大画布','＋',()=>setZoom(zoomStops.find(n=>n>scale+.001) ?? scale));
  const fit=createButton('适应画布','适应',()=>{
    if (!layout || !viewport.clientWidth) return;
    setZoom(Math.min(1,viewport.clientWidth/layout.width,viewport.clientHeight/layout.height));
    viewport.scrollTo(0,0);
  });
  controls.append(minus,level,plus,fit);
  const count=document.createElement('small');
  bar.append(headingEl,count);
  if(addStep)bar.append(addStep);
  const viewport=document.createElement('div');
  viewport.className='fc-viewport';
  viewport.tabIndex=0;
  viewport.setAttribute('role','region');
  viewport.setAttribute('aria-label','流程画布，方向键滚动，选择步骤后可编辑');
  const sheet=svg('svg',{class:'fc-sheet',role:'group','aria-label':'排障步骤与分支'});
  const empty=document.createElement('p');
  empty.className='fc-empty';
  empty.textContent='添加步骤后，可在此连接流程。';
  viewport.append(sheet,empty);
  container.replaceChildren(bar,viewport,controls);
  const markerId='fc-arrow-'+crypto.randomUUID();
  const defs=svg('defs');
  for (const suffix of ['','-on']) {
    const marker=svg('marker',{id:markerId+suffix,viewBox:'0 0 10 10',refX:8,refY:5,markerWidth:7,
      markerHeight:7,orient:'auto-start-reverse',markerUnits:'userSpaceOnUse'});
    marker.append(svg('path',{d:'M 1 1 L 9 5 L 1 9 Z',class:suffix?'fc-arrow-on':'fc-arrow'}));
    defs.append(marker);
  }
  let layout, selection, signature, scale=1, frame=0;
  let stepItems=new Map(), edgeItems=[];
  function sizeSheet() {
    if (!layout) return;
    sheet.setAttribute('width',Math.ceil(layout.width*scale));
    sheet.setAttribute('height',Math.ceil(layout.height*scale));
    sheet.setAttribute('viewBox','0 0 '+layout.width+' '+layout.height);
    level.textContent=Math.round(scale*100)+'%';
    minus.disabled=scale<=zoomStops[0];
    plus.disabled=scale>=zoomStops.at(-1);
  }
  function setZoom(next) {
    if (!(next>0) || !layout) return;
    const oldRect=sheet.getBoundingClientRect(), box=viewport.getBoundingClientRect();
    const cx=box.left+viewport.clientWidth/2, cy=box.top+viewport.clientHeight/2;
    const centerX=(cx-oldRect.left)/scale, centerY=(cy-oldRect.top)/scale;
    scale=next; sizeSheet();
    const rect=sheet.getBoundingClientRect();
    viewport.scrollBy(rect.left+centerX*scale-cx,rect.top+centerY*scale-cy);
  }
  function focusStep(id) {
    const node=stepItems.get(id)?.shape;
    if (!node) return;
    const rect=node.getBoundingClientRect(), box=viewport.getBoundingClientRect();
    viewport.scrollBy(rect.left+rect.width/2-box.left-viewport.clientWidth/2,
      rect.top+rect.height/2-box.top-viewport.clientHeight/2);
  }
  function update(graph,selectedId) {
    count.textContent=graph.steps.length+' 个步骤';
    const next=JSON.stringify([graph.entry,graph.service,(graph.steps || []).map(s=>[s.id,s.title,s.kind,s.actor,s.scope,s.customButtons,
      (s.actions || []).map(a=>[a.label,a.type,a.target,a.url])])]);
    if (next!==signature) {
      const initial=signature===undefined;
      const focused=sheet.contains(document.activeElement)?document.activeElement.dataset.stepId:null;
      signature=next;
      layout=layoutFlow(graph);
      const lines=svg('g',{'aria-hidden':'true'}), labels=svg('g',{'aria-hidden':'true'}), cards=svg('g');
      stepItems=new Map(); edgeItems=[];
      for (const edge of layout.edges) {
        const path=svg('path',{d:edge.d,class:'fc-line'});
        const label=svg('g',{class:'fc-edge-label'});
        label.append(svg('title',{},edge.fullLabel),
          svg('rect',{x:edge.labelX-edge.labelWidth/2,y:edge.labelY-10,width:edge.labelWidth,height:20,rx:5}),
          svg('text',{x:edge.labelX,y:edge.labelY+4,'text-anchor':'middle'},edge.label));
        lines.append(path); labels.append(label);
        edgeItems.push({path,label,from:edge.from.key});
      }
      for (const node of layout.nodes) {
        const shape=nodeShape(node,graph.entry);
        cards.append(shape);
        if (node.step) stepItems.set(node.key,{shape});
      }
      sheet.replaceChildren(defs,lines,labels,cards);
      sheet.toggleAttribute('hidden',!stepItems.size);
      empty.hidden=!!stepItems.size;
      sizeSheet();
      if (focused) stepItems.get(focused)?.shape.focus({preventScroll:true});
      if (initial) {
        frame=requestAnimationFrame(()=>{
          if (viewport.clientWidth) {
            const initialWidth=(Math.min(3,layout.nodes.filter(n=>n.rank===1).length)||1)*(CARD_WIDTH+COLUMN_GAP)-COLUMN_GAP+2*MARGIN;
            scale=Math.max(.8,Math.min(1,viewport.clientWidth/initialWidth));
            sizeSheet(); focusStep(selection);
          }
        });
      }
    }
    selection=selectedId;
    for (const [id,{shape}] of stepItems) shape.setAttribute('aria-pressed',String(id===selectedId));
    for (const edge of edgeItems) {
      const active=edge.from===selectedId;
      edge.path.classList.toggle('fc-active',active);
      edge.label.classList.toggle('fc-active',active);
      edge.path.setAttribute('marker-end','url(#'+markerId+(active?'-on':'')+')');
    }
  }
  function selectNode(event) {
    const step=event.target.closest('.fc-step,[data-owner-step]');
    if(!step)return;
    event.preventDefault();
    onSelect(step.dataset.stepId || step.dataset.ownerStep,step.dataset.actionId,step.dataset.actionType);
  }
  sheet.addEventListener('click',selectNode);
  sheet.addEventListener('keydown',event=>{
    if(event.key==='Enter' || event.key===' ')selectNode(event);
  });
  let drag;
  viewport.addEventListener('pointerdown',event=>{
    if (event.pointerType!=='mouse' || event.button!==0 || event.target.closest('.fc-step,[data-owner-step]')) return;
    drag={x:event.clientX,y:event.clientY,left:viewport.scrollLeft,top:viewport.scrollTop};
    viewport.setPointerCapture(event.pointerId); viewport.classList.add('fc-panning');
  });
  viewport.addEventListener('pointermove',event=>{
    if (drag) viewport.scrollTo(drag.left+drag.x-event.clientX,drag.top+drag.y-event.clientY);
  });
  viewport.addEventListener('lostpointercapture',()=>{drag=null;viewport.classList.remove('fc-panning');});
  return {update,focusStep,destroy(){cancelAnimationFrame(frame);container.replaceChildren();}};
}
