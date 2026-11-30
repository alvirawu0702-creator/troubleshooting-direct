/* Render the published guide as an overview. The button list and the graph share the same step IDs. */

  const svgNS='http://www.w3.org/2000/svg';
  const format=new Intl.NumberFormat('zh-CN');
  const instances=new WeakMap();
  const palette={
    step:'var(--flow-step)', complete:'var(--flow-complete)',
    stop:'var(--flow-stop)', external:'var(--flow-external)'
  };
  function html(tag,className,text) {
    const el=document.createElement(tag);
    if(className)el.className=className;
    if(text!=null)el.textContent=text;
    return el;
  }
  function svg(tag,attrs) {
    const el=document.createElementNS(svgNS,tag);
    Object.entries(attrs).forEach(([name,value])=>el.setAttribute(name,String(value)));
    return el;
  }
  function category(step){
    const kind=(step.kind||'').toLowerCase();
    if(step.analyticsOutcome==='unsuccessful')return 'stop';
    if(['complete','resolved','success'].includes(kind))return 'complete';
    if(['ticket','store','service','purchase','external'].includes(kind))return 'external';
    if(kind==='stop'||kind==='failed')return 'stop';
    return 'step';
  }
  function makeGraph(steps){
    const byId=new Map(steps.map(step=>[step.id,{step,kind:category(step),in:[],out:[]}]));
    const edges=[];
    for(const [id,from] of byId){
      for(const action of from.step.actions||[]){
        const to=byId.get(action.target)||byId.get(action.targetStepId);
        if(!to)continue;
        const edge={from,to,action,key:id+'/'+action.id};
        from.out.push(edge);to.in.push(edge);edges.push(edge);
      }
    }
    const nodes=[],seen=new Set();
    // Adjacent cells follow real destinations. Shared outcomes are drawn once, at the end.
    function visit(n){
      if(seen.has(n))return;seen.add(n);nodes.push(n);
      for(const edge of n.out)if(edge.to.kind==='step')visit(edge.to);
    }
    for(const node of byId.values())if(node.kind==='step')visit(node);
    for(const node of byId.values())if(!seen.has(node)){seen.add(node);nodes.push(node)}
    nodes.forEach((node,i)=>node.index=i);
    return {nodes,edges};
  }
  function quantity(node,stats){
    if(node.kind==='external')return null;
    const item=(stats.steps||stats)[node.step.id];
    if(Number.isFinite(item?.reached))return item.reached;
    return null;
  }
  const percent=new Intl.NumberFormat('zh-CN',{style:'percent',maximumFractionDigits:1});
  function edgeFlow(edge,stats){
    const step=(stats.steps||stats)[edge.from.step.id];
    const source=Number.isFinite(step?.reached)?step.reached:null;
    const value=step?.actions?.[edge.action.id]?.arrived;
    const arrived=edge.to.kind!=='external' && Number.isFinite(value)?value:null;
    let state;
    if(edge.to.kind==='external')state='external';
    else if(source===0)state='no-source';
    else if(source==null || arrived==null || source<0 || arrived<0 || arrived>source)state='missing';
    else state=arrived===0?'zero':'positive';
    const share=state==='positive'||state==='zero'?arrived/source:null;
    const width=state==='positive'?20*share:state==='zero'?1:1.6;
    return {state,share,source,arrived,width};
  }
  function flowReadout(flow){
    switch(flow.state){
      case 'positive':
      case 'zero':return format.format(flow.arrived)+' / '+format.format(flow.source)+' 次 · '+percent.format(flow.share);
      case 'external':return '外部页面到达未知'+(flow.source==null?'':' · 来源步骤 '+format.format(flow.source)+' 次');
      case 'no-source':return '来源步骤 0 次到达 · 占比不可计算';
      default:return '到达记录不完整 · 占比未知';
    }
  }
  function roundCorners(points,radius=5){
    const pts=points.filter((p,i)=>!i||p[0]!==points[i-1][0]||p[1]!==points[i-1][1]);
    let d='M'+pts[0].join(',');
    for(let i=1;i<pts.length-1;i++){
      const [a,b,c]=pts.slice(i-1,i+2);
      const da=Math.hypot(a[0]-b[0],a[1]-b[1]),dc=Math.hypot(c[0]-b[0],c[1]-b[1]);
      const r=Math.min(radius,da/2,dc/2);
      const near=(p,dist)=>[b[0]+(p[0]-b[0])*r/dist,b[1]+(p[1]-b[1])*r/dist].join(',');
      d+=' L'+near(a,da)+' Q'+b.join(',')+' '+near(c,dc);
    }
    return d+' L'+pts.at(-1).join(',');
  }
  // Non-adjacent edges use dedicated tracks around the rows. Disjoint segments can reuse a track.
  function reserveTrack(tracks,start,end,width) {
    const low=Math.min(start,end),high=Math.max(start,end);
    let track=tracks.find(t=>t.spans.every(([a,b])=>b<low || a>high));
    if(!track){track={size:0,spans:[]};tracks.push(track)}
    track.size=Math.max(track.size,width);
    track.spans.push([low,high]);return track;
  }
  function stackTracks(tracks,padding) {
    let cursor=0;
    for(const track of tracks){track.offset=cursor+track.size/2;cursor+=track.size+padding}
    return cursor;
  }
  function arrange(nodes,edges,W,stats,columnCap=Infinity) {
    const narrow=W<670;
    const minWidth=narrow?133:164,gapX=narrow?20:40;
    const pad=narrow?15:32;
    const limit=Math.max(1,Math.floor((W-2*pad+gapX)/(minWidth+gapX)));
    const groups=['step','result','external'].map(type=>nodes.filter(n=>
      type==='result' ? ['complete','stop'].includes(n.kind) : n.kind===type));
    const cols=Math.min(columnCap,limit,Math.max(...groups.map(g=>g.length)));
    const rows=[];
    function parentPos(n){
      const known=n.in.map(e=>e.from.box?.pos).filter(Number.isFinite);
      return known.length?known.reduce((sum,x)=>sum+x,0)/known.length:.5;
    }
    for(const [groupIndex,members] of groups.entries()){
      if(!members.length)continue;
      if(groupIndex)members.sort((a,b)=>parentPos(a)-parentPos(b));
      const cap=Math.ceil(members.length/Math.ceil(members.length/cols));
      for(let i=0;i<members.length;i+=cap){
        const row=members.slice(i,i+cap);
        if(groupIndex===0 && i/cap%2===1)row.reverse();
        const rowIndex=rows.length;
        row.forEach((n,j)=>{n.box={row:rowIndex,col:j,pos:row.length===1?.5:j/(row.length-1)};});
        rows.push(row);
      }
    }
    const rails={left:[],right:[]};
    const gaps=Array.from({length:rows.length+1},()=>({tracks:[],edges:new Set()}));
    for(const edge of edges){
      const a=edge.from.box,b=edge.to.box;
      edge.rail=null;edge.over=null;
      edge.width=edgeFlow(edge,stats).width;
      const delta=b.row-a.row;
      if(!delta && Math.abs(a.col-b.col)===1){
        edge.exit=b.col>a.col?'right':'left';edge.entry=edge.exit==='left'?'right':'left';
      }else if(!delta){edge.exit='top';edge.entry='top';}
      else {edge.exit=delta>0?'bottom':'top';edge.entry=delta>0?'top':'bottom';}
      if(Math.abs(delta)>1){
        edge.side=a.pos+b.pos<1?'left':'right';
        edge.rail=reserveTrack(rails[edge.side],a.row,b.row,edge.width);
      }
      for(let i=Math.min(a.row,b.row)+1;i<=Math.max(a.row,b.row);i++)gaps[i].edges.add(edge);
    }
    const leftRail=stackTracks(rails.left,4),rightRail=stackTracks(rails.right,4);
    const minReadable=narrow?116:148;
    const room=W-2*pad-(cols-1)*gapX;
    if(cols>1 && (room-leftRail-rightRail)/cols<minReadable){
      return arrange(nodes,edges,W,stats,cols-1);
    }
    // A very dense graph on a narrow phone keeps readable cards and shares the side gutters.
    const railScale=Math.min(1,Math.max(0,room-cols*minReadable)/Math.max(1,leftRail+rightRail));
    const left=pad+leftRail*railScale,right=pad+rightRail*railScale;
    const nodeW=Math.min(248,(W-left-right-(cols-1)*gapX)/cols);
    const first=left+nodeW/2,last=W-right-nodeW/2,span=last-first;
    for(const row of rows){
      const weighted=row[0].kind!=='step' && row.length<cols;
      const centers=row.map(n=>first+span*(weighted?parentPos(n):n.box.pos));
      for(let i=1;i<centers.length;i++)centers[i]=Math.max(centers[i],centers[i-1]+nodeW+gapX);
      for(let i=centers.length-1;i>=0;i--)centers[i]=Math.min(centers[i],i===centers.length-1?last:centers[i+1]-nodeW-gapX);
      row.forEach((n,i)=>{
        Object.assign(n.box,{x:centers[i],w:nodeW,pos:span?(centers[i]-first)/span:.5});
      });
    }
    for(const edge of edges){
      const a=edge.from.box,b=edge.to.box;
      if(edge.rail){
        const x=edge.side==='left'?7+edge.rail.offset*railScale:W-7-edge.rail.offset*railScale;
        edge.railX=x;
        edge.depart=reserveTrack(gaps[a.row+(edge.exit==='bottom'?1:0)].tracks,a.x,x,edge.width);
        edge.approach=reserveTrack(gaps[b.row+(edge.entry==='bottom'?1:0)].tracks,b.x,x,edge.width);
      }else if(a.row===b.row && edge.exit==='top'){
        edge.over=reserveTrack(gaps[a.row].tracks,a.x,b.x,edge.width);
      }
    }
    for(const n of nodes){
      const endpoints=[...n.out.map(e=>({e,key:'sourcePort',side:e.exit,other:e.to})),
        ...n.in.map(e=>({e,key:'targetPort',side:e.entry,other:e.from}))];
      for(const side of ['left','right','top','bottom']){
        const ports=endpoints.filter(p=>p.side===side);
        ports.sort((p,q)=>p.other.box.x-q.other.box.x||p.other.box.row-q.other.box.row);
        let total=ports.reduce((sum,p)=>sum+p.e.width,0)+Math.max(0,ports.length-1)*5;
        const isVertical=side==='left'||side==='right';
        if(isVertical)n.box.portHeight=Math.max(n.box.portHeight||0,total+16);
        // On a highly connected node, ports are distributed across the full available side.
        const scale=!isVertical&&total>nodeW-22?(nodeW-22)/total:1;
        let cursor=-total/2;
        for(const p of ports){p.e[p.key]=(cursor+p.e.width/2)*scale;cursor+=p.e.width+5;}
      }
    }
    function position(){
      const rowH=rows.map(row=>Math.max(...row.map(n=>Math.max(n.control.offsetHeight,n.box.portHeight||0))));
      let y=0;
      for(let i=0;i<gaps.length;i++){
        const gap=gaps[i],channels=stackTracks(gap.tracks,7);
        // Each row band expands for routed edges, branch fan-out and real wrapped label height.
        const border=i===0||i===rows.length;
        const base=border?(narrow?20:35):(narrow?40:70);
        const clearance=border?14:(narrow?19:26);
        const height=Math.max(base, channels+clearance*2) +
          (border?0:Math.min(60,gap.edges.size*(narrow?2:4)));
        gap.center=y+height/2;
        for(const track of gap.tracks)track.y=gap.center-channels/2+track.offset;
        y+=height;
        if(i<rows.length){
          for(const n of rows[i]){
            n.box.h=rowH[i];n.box.y=y+rowH[i]/2;
            Object.assign(n.control.style,{left:(n.box.x-nodeW/2)+'px',top:y+'px',height:rowH[i]+'px'});
          }
          y+=rowH[i];
        }
      }
      return Math.ceil(y);
    }
    return {cols,nodeW,position};
  }
  function port(box,side,shift){
    if(side==='left'||side==='right')return [box.x+(side==='left'?-1:1)*box.w/2,box.y+shift];
    return [box.x+shift,box.y+(side==='top'?-1:1)*box.h/2];
  }
  function edgePath(edge){
    const start=port(edge.from.box,edge.exit,edge.sourcePort);
    const end=port(edge.to.box,edge.entry,edge.targetPort);
    if(edge.rail)return roundCorners([start,[start[0],edge.depart.y],[edge.railX,edge.depart.y],
      [edge.railX,edge.approach.y],[end[0],edge.approach.y],end],7);
    if(edge.over)return roundCorners([start,[start[0],edge.over.y],[end[0],edge.over.y],end],7);
    if(edge.exit==='left'||edge.exit==='right'){
      const mid=(start[0]+end[0])/2;
      return 'M'+start+' C'+mid+','+start[1]+' '+mid+','+end[1]+' '+end;
    }
    const mid=(start[1]+end[1])/2;
    return 'M'+start+' C'+start[0]+','+mid+' '+end[0]+','+mid+' '+end;
  }
  function buildBoard(board,steps,stats,onStep){
    const {nodes,edges}=makeGraph(steps);
    const count=nodes.length;
    if(!count){board.replaceChildren(html('p','ov-empty','当前文章没有可展示的步骤。'));return}
    const W=Math.max(250,Math.floor(board.clientWidth));
    const layout=arrange(nodes,edges,W,stats);
    const {cols,nodeW}=layout;
    board.style.setProperty('--ov-cols',cols);
    const fragments=document.createDocumentFragment();
    const drawing=svg('svg',{class:'ov-lines',width:'100%',height:'100%',viewBox:'0 0 '+W+' 1',role:'group','aria-label':'分支流向，聚焦或点选连线查看到达占比'});
    const defs=svg('defs',{});
    const uid='ov'+Math.random().toString(36).slice(2,10);
    for(const [key,color] of Object.entries(palette)){
      const marker=svg('marker',{id:uid+key,markerUnits:'userSpaceOnUse',markerWidth:7,markerHeight:8,viewBox:'0 0 7 8',refX:6,refY:4,orient:'auto'});
      marker.append(svg('path',{d:'M0,0 L7,4 L0,8 Z',fill:color}));defs.append(marker);
    }
    drawing.append(defs);fragments.append(drawing);
    const typeNumber={step:0,complete:0,stop:0,external:0};
    const describeType={step:'分析步骤',complete:'完成',stop:'停止排障',external:'外部入口'};
    for(const node of nodes){
      const button=html('button','ov-node ov-'+node.kind);
      node.control=button;button.type='button';button.dataset.overviewStep=node.step.id;
      button.style.width=nodeW+'px';
      const title=node.step.title;
      node.displayTitle=title;
      const heading=html('span','ov-title',title);
      const value=quantity(node,stats);
      const qty=html('span','ov-value',node.kind==='external'?'外部入口':value==null?'暂无样本':format.format(value)+' 次到达');
      const idx=++typeNumber[node.kind];
      const code=node.kind==='step'?String(idx).padStart(2,'0'):node.kind==='complete'?'✓':node.kind==='stop'?'■':'↗';
      button.append(html('span','ov-index',code),heading,qty);
      const directions=node.out.map(e=>e.action.label+' → '+e.to.step.title+'；'+flowReadout(edgeFlow(e,stats)));
      button.title=node.step.title+(directions.length?'\n'+directions.join('\n'):'');
      button.setAttribute('aria-label',[describeType[node.kind],node.step.title,qty.textContent,'查看详情'].join('，'));
      button.onclick=()=>onStep(node.step.id);
      fragments.append(button);
    }
    board.replaceChildren(fragments);
    const height=layout.position();
    board.style.height=height+'px';
    drawing.setAttribute('viewBox','0 0 '+W+' '+height);

    const inspector=board.parentElement.querySelector('.ov-flow-inspect');
    const idleText='悬停、轻点或用键盘聚焦流线可查看到达次数和占比。';
    inspector.textContent=idleText;
    const bubble=html('aside','ov-flow-bubble');
    bubble.hidden=true;
    bubble.setAttribute('aria-label','选中流向');
    const bubbleContent=html('div','ov-flow-popup-content');
    const bubbleClose=html('button','ov-flow-popup-close','×');
    bubbleClose.type='button';bubbleClose.setAttribute('aria-label','收起流向读数');
    bubble.append(bubbleContent,bubbleClose);board.append(bubble);
    let pinned=null,hoveredEdge=null,focusedEdge=null,hoveredNode=null,focusedNode=null;
    function refreshSelection(){
      const edge=focusedEdge||pinned||hoveredEdge;
      bubble.hidden=!pinned;
      if(!edge){
        inspector.textContent=idleText;
        illuminate(focusedNode||hoveredNode);
        return;
      }
      for(const other of edges)other.control.style.opacity=other===edge?'1':'.22';
      for(const node of nodes)node.control.classList.toggle('ov-muted',node!==edge.from && node!==edge.to);
      const names=edge.from.displayTitle+' → '+edge.to.displayTitle;
      inspector.replaceChildren(html('strong','ov-flow-direction',names),html('span','ov-flow-branch',edge.action.label),
        html('span','ov-flow-readout',flowReadout(edge.flow)));
      if(pinned){
        const chosen=pinned.from.displayTitle+' → '+pinned.to.displayTitle;
        bubbleContent.replaceChildren(html('strong','ov-flow-popup-title',chosen),
          html('span','ov-flow-popup-label',pinned.action.label),
          html('strong','ov-flow-popup-value',flowReadout(pinned.flow)));
      }
    }
    function setPin(edge){
      pinned=edge;
      for(const item of edges)item.hit.setAttribute('aria-pressed',String(item===pinned));
      refreshSelection();
    }
    bubbleClose.onclick=()=>{const previous=pinned;setPin(null);previous?.hit.focus({preventScroll:true})};
    edges.forEach((edge,i)=>{
      const flow=edgeFlow(edge,stats),tone=flow.state==='positive'?edge.to.kind:'external',d=edgePath(edge,i);
      const path=svg('path',{'data-from':edge.from.step.id,'data-to':edge.to.step.id,'data-action':edge.action.id,
        'data-flow-state':flow.state,d,fill:'none',stroke:palette[tone],
        'stroke-width':flow.width,'stroke-linecap':flow.state==='positive'?'butt':'round',
        'marker-end':'url(#'+uid+tone+')','pointer-events':'none','aria-hidden':'true'});
      if(flow.share!=null)path.dataset.share=flow.share;
      if(flow.arrived!=null)path.dataset.arrived=flow.arrived;
      if(flow.source!=null)path.dataset.sourceReached=flow.source;
      if(flow.state!=='positive')path.setAttribute('stroke-dasharray',flow.state==='zero'?'1 4':'5 4');
      edge.flow=flow;edge.control=path;
      const label=edge.from.displayTitle+' → '+edge.to.displayTitle+'，'+edge.action.label+'，'+flowReadout(flow);
      const hit=svg('path',{class:'ov-flow-hit','data-flow-hit':edge.key,
        d,fill:'none',stroke:'transparent','stroke-width':Math.max(16,flow.width+8),
        'pointer-events':'stroke',tabindex:0,role:'button','aria-label':label,'aria-pressed':'false'});
      const tooltip=svg('title',{});tooltip.textContent=label;hit.append(tooltip);
      hit.addEventListener('pointerenter',e=>{if(e.pointerType!=='touch'){hoveredEdge=edge;refreshSelection()}});
      hit.addEventListener('pointerleave',()=>{if(hoveredEdge===edge){hoveredEdge=null;refreshSelection()}});
      hit.addEventListener('focus',()=>{focusedEdge=edge;refreshSelection()});
      hit.addEventListener('blur',()=>{if(focusedEdge===edge){focusedEdge=null;refreshSelection()}});
      function select(){
        hit.focus({preventScroll:true});
        setPin(pinned===edge?null:edge);
      }
      hit.addEventListener('click',select);
      hit.addEventListener('keydown',e=>{
        if(e.key==='Enter'||e.key===' '){e.preventDefault();select()}
        if(e.key==='Escape'&&pinned)setPin(null);
      });
      edge.hit=hit;drawing.append(path,hit);
    });
    function illuminate(active){
      const neighbors=new Set([active]);
      for(const edge of edges){
        const related=active===edge.from||active===edge.to;
        edge.control.style.opacity=active?(related?'1':'.1'):'';
        if(related){neighbors.add(edge.from);neighbors.add(edge.to);drawing.append(edge.control)}
      }
      for(const n of nodes)n.control.classList.toggle('ov-muted',Boolean(active&&!neighbors.has(n)));
    }
    nodes.forEach(n=>{
      n.control.onpointerenter=e=>{if(e.pointerType!=='touch'){hoveredNode=n;refreshSelection()}};
      n.control.onpointerleave=()=>{if(hoveredNode===n){hoveredNode=null;refreshSelection()}};
      n.control.onfocus=()=>{focusedNode=n;refreshSelection()};
      n.control.onblur=()=>{if(focusedNode===n){focusedNode=null;refreshSelection()}};
    });
  }
  export function renderOverview(container,{steps,stats={},onStep}){
    const previous=instances.get(container);
    if(previous)previous.disconnect();
    const board=html('div','overview-board');
    const footer=html('div','ov-legend');
    board.setAttribute('role','group');board.setAttribute('aria-label','全部分析步骤与分支');
    const types=new Set(steps.map(category));
    for(const [type,label] of [['step','排障步骤'],['complete','完成'],['stop','停止排障'],['external','外部入口']]){
      if(!types.has(type))continue;
      const item=html('span','ov-key',label);item.style.setProperty('--ov-key',palette[type]);footer.append(item);
    }
    footer.append(html('span','ov-scale-title','线宽＝流向目标的次数 ÷ 来源步骤到达次数'));
    for(const [label,width,dash] of [['25%',5,''],['75%',15,''],['0%',1,'1 4'],['未知或无分母',1.6,'5 4']]){
      const key=html('span','ov-scale-item');
      const sample=svg('svg',{viewBox:'0 0 31 17',width:31,height:17,'aria-hidden':'true'});
      const line=svg('line',{x1:1,x2:30,y1:8.5,y2:8.5,stroke:dash?palette.external:palette.step,'stroke-width':width});
      if(dash)line.setAttribute('stroke-dasharray',dash);
      sample.append(line);key.append(sample,document.createTextNode(label));footer.append(key);
    }
    const inspector=html('div','ov-flow-inspect');
    inspector.setAttribute('role','status');inspector.setAttribute('aria-live','polite');
    container.replaceChildren(board,footer,inspector);
    let lastWidth=0;
    function draw(){
      if(board.clientWidth<50||board.clientWidth===lastWidth)return;
      lastWidth=board.clientWidth;const active=board.getRootNode().activeElement?.dataset.overviewStep;
      const activeEdge=board.getRootNode().activeElement?.dataset.flowHit;
      buildBoard(board,steps,stats||{},onStep);
      if(active)board.querySelector('[data-overview-step="'+CSS.escape(active)+'"]')?.focus({preventScroll:true});
      else if(activeEdge)board.querySelector('[data-flow-hit="'+CSS.escape(activeEdge)+'"]')?.focus({preventScroll:true});
    }
    const observer=new ResizeObserver(draw);
    instances.set(container,observer);observer.observe(board);draw();
  }
  export function disposeOverview(container){instances.get(container)?.disconnect();instances.delete(container)}