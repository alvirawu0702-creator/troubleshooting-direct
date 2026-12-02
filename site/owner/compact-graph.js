// Compute topology exclusively from the frozen release. Titles can repeat; IDs cannot.
const external = new Set(['ticket', 'store', 'purchase']);
const NS = 'http://www.w3.org/2000/svg';
let graphSerial = 0;

export function graphTopology(graph) {
  const steps = graph.steps;
  const byId = new Map(steps.map(step => [step.id, step]));
  if (byId.size !== steps.length) throw new Error('Duplicate release step ID');
  const links = new Map(steps.map(step => [step.id, new Map()]));
  const missingTargets = new Map();
  const edges = [];
  for (const step of steps) {
    const outgoing = links.get(step.id);
    for (const action of step.actions ?? []) {
      if (external.has(action.type)) continue;
      if (!byId.has(action.target)) {
        if (!missingTargets.has(step.id)) missingTargets.set(step.id, []);
        missingTargets.get(step.id).push(action);
        continue;
      }
      if (!outgoing.has(action.target)) {
        const edge = {source: step.id, target: action.target, actions: []};
        edges.push(edge);
        outgoing.set(action.target, edge);
      }
      outgoing.get(action.target).actions.push(action);
    }
  }
  // Reverse postorder ranks forward edges. Keep every back edge for the renderer.
  const marked = new Set(), active = new Set(), order = [];
  let hasCycle = false;
  function visit(id) {
    if (!byId.has(id) || marked.has(id)) return;
    marked.add(id);
    active.add(id);
    for (const target of links.get(id).keys()) {
      if (active.has(target)) hasCycle = true;
      else visit(target);
    }
    active.delete(id);
    order.push(id);
  }
  visit(graph.entry);
  const unreachable = new Set(steps.filter(s => !marked.has(s.id)).map(s => s.id));
  for (const step of steps) visit(step.id);
  order.reverse();
  const position = new Map(order.map((id, i) => [id, i]));
  const ranks = new Map(order.map(id => [id, 0]));
  for (const id of order) {
    for (const target of links.get(id).keys()) {
      if (position.get(target) > position.get(id))
        ranks.set(target, Math.max(ranks.get(target), ranks.get(id) + 1));
    }
  }
  const levels = [];
  for (const {id} of steps) (levels[ranks.get(id)] ??= []).push(id);
  return {steps, levels, edges, links, unreachable, missingTargets, hasCycle};
}

// Consecutive solitary levels share a band. The phone reads down; the PC reads across.
function packLevels(levels, mobile) {
  const bands = [];
  for (let i = 0; i < levels.length; i++) {
    const level = levels[i];
    if (level.length === 1 && levels[i + 1]?.length === 1) {
      const pair = [level[0], levels[++i][0]];
      if (bands.length % 2) pair.reverse();
      bands.push(pair);
    } else if (mobile) {
      for (let j = 0; j < level.length; j += 3) bands.push(level.slice(j, j + 3));
    } else bands.push(level);
  }
  return bands;
}

export function shouldPreferDirectory(graph, viewportWidth) {
  const topology = graphTopology(graph);
  if (topology.hasCycle || topology.unreachable.size || topology.missingTargets.size) return true;
  if (viewportWidth >= 768) return false;
  if (topology.steps.length >= 9 || [...topology.links.values()].some(next => next.size >= 3)) return true;
  return packLevels(topology.levels, true).some(band => band.length * 104 + (band.length - 1) * 16 + 32 > viewportWidth);
}

const mobileWidth = (count, available) =>
  Math.max(100, Math.min(count === 3 ? 115 : 148, Math.floor((available - 32 - (count - 1) * 16) / count)));

// The layout stores band bounds in major/minor coordinates so the same obstacle-free
// gutters work for both orientations. Only the final coordinates change orientation.
export function arrangeGraph(topology, {mobile, width, height, measured = new Map()}) {
  const bands = packLevels(topology.levels, mobile);
  const pad = mobile ? 18 : 38;
  const sizes = new Map();
  for (const band of bands) for (const id of band)
    sizes.set(id, {width:mobile ? mobileWidth(band.length, width) : 202,
      height:Math.max(68, Math.ceil(measured.get(id) || 68))});
  const crossGap = mobile ? 16 : 40;
  const dimensions = bands.map(band => ({
    span: Math.max(...band.map(id => sizes.get(id)[mobile ? 'height' : 'width'])),
    cross: band.reduce((sum,id) => sum + sizes.get(id)[mobile ? 'width' : 'height'], 0) + crossGap * (band.length - 1)
  }));
  const cross = Math.max(mobile ? width : 260, ...dimensions.map(d => d.cross + 2 * pad));
  const content = dimensions.reduce((sum,d) => sum + d.span, 0);
  const availableGap = (height - 2 * pad - content) / Math.max(1, bands.length - 1);
  const gap = mobile ? Math.max(24, Math.min(48, availableGap)) : 96;
  const nodes = new Map();
  let major = pad;
  bands.forEach((band, i) => {
    const dim = dimensions[i];
    dim.start = major;
    dim.end = major + dim.span;
    let minor = (cross - dim.cross) / 2;
    for (const id of band) {
      const size = sizes.get(id);
      nodes.set(id, {id, band:i, ...size, major, minor,
        x:mobile ? minor : major, y:mobile ? major : minor});
      minor += size[mobile ? 'width' : 'height'] + crossGap;
    }
    major = dim.end + gap;
  });
  const length = bands.length ? major - gap + pad : 2 * pad;
  const mapPoint = (major, minor) => mobile ? [minor,major] : [major,minor];
  const routed = topology.edges.map((edge,i) => {
    const a = nodes.get(edge.source), b = nodes.get(edge.target);
    const ad = dimensions[a.band], bd = dimensions[b.band];
    const aMajor = a[mobile ? 'height':'width'], bMajor = b[mobile ? 'height':'width'];
    const aMinor = a[mobile ? 'width':'height'], bMinor = b[mobile ? 'width':'height'];
    const ac = a.minor + aMinor / 2, bc = b.minor + bMinor / 2;
    const start = a.major + aMajor, finish = b.major;
    const exit = ad.end + (mobile ? 11 : 25) + i % 3 * 2;
    const entry = bd.start - (mobile ? 10 : 22) - i % 3 * 2;
    let points;
    if (a.id === b.id) {
      const side = a.minor + aMinor;
      const outside = side + 8;
      points = [[a.major+aMajor*.6,side],[a.major+aMajor*.6,outside],
        [entry,outside],[entry,bc],[finish,bc]];
    } else if (a.band === b.band && Math.abs(bands[a.band].indexOf(a.id) - bands[b.band].indexOf(b.id)) === 1) {
      const forward = ac < bc;
      const mid = a.major + Math.min(aMajor,bMajor)/2;
      points = [[mid,forward ? a.minor + aMinor : a.minor],[mid,forward ? b.minor : b.minor + bMinor]];
    } else if (b.band === a.band + 1) {
      const channel = ad.end + gap * (.4 + (i % 3) * .1);
      points = [[start,ac],[channel,ac],[channel,bc],[finish,bc]];
    } else {
      const lane = 4 + (i % 3) * 3;
      const side = ac + bc < cross ? lane : cross - lane;
      points = [[start,ac],[exit,ac],[exit,side],[entry,side],[entry,bc],[finish,bc]];
    }
    return {...edge, points:points.map(p => mapPoint(...p))};
  });
  return {nodes, edges:routed, width: mobile ? cross : length, height: mobile ? length : cross};
}

function svg(tag, attrs = {}) {
  const element = document.createElementNS(NS, tag);
  for (const [key,value] of Object.entries(attrs)) element.setAttribute(key, String(value));
  return element;
}

function roundedPath(coords) {
  const p = coords.filter(([x,y],i) => i === 0 || x !== coords[i-1][0] || y !== coords[i-1][1]);
  let d = 'M' + p[0].join(' ');
  for (let i = 1; i + 1 < p.length; i++) {
    const a = p[i-1], b = p[i], c = p[i+1];
    const ab = Math.hypot(a[0]-b[0],a[1]-b[1]), bc = Math.hypot(c[0]-b[0],c[1]-b[1]);
    const r = Math.min(8, ab/2, bc/2);
    const before = b.map((n,k) => n+(a[k]-n)*r/ab);
    const after = b.map((n,k) => n+(c[k]-n)*r/bc);
    d += 'L'+before.join(' ')+'Q'+b.join(' ')+' '+after.join(' ');
  }
  return d+'L'+p.at(-1).join(' ');
}

function stepStyle(s) {
  if (s.kind === 'stop') return ['stop','#8c4250','停止','Stop'];
  if (s.kind === 'complete' || s.kind === 'resolved') return ['eye','#237668','完成','End'];
  if (s.actor === 'professional') return ['tool','#a15d14','专业','Service'];
  if (s.scope === 'restricted') return ['lock','#7752b7','受限','Restricted'];
  return s.actions?.length > 1 ? ['branch','#335bbc','步骤','Step'] : ['book','#246d76','步骤','Step'];
}

function nodeButton(step, number, {mobile, zoomed, lang, onSelect, selectedId}, notes) {
  const btn = document.createElement('button');
  const [icon,color,zh,en] = stepStyle(step);
  btn.type = 'button';
  btn.className = 'cg-node';
  btn.dataset.stepId = step.id;
  btn.style.setProperty('--node-color', color);
  if (selectedId === step.id) btn.setAttribute('aria-current','step');
  if (!mobile || zoomed) {
    const badge = document.createElement('span');
    badge.className = 'cg-badge';
    const image = document.createElement('img');
    image.alt = ''; image.width = 20; image.height = 20;
    image.src = new URL('./compact-graph-assets/'+icon+'.svg',import.meta.url).href;
    badge.append(image); btn.append(badge);
  }
  const meta = document.createElement('span');
  meta.className = 'cg-meta';
  meta.textContent = number + '  ·  ' + (lang === 'en' ? en : zh);
  const title = document.createElement('span');
  title.className = 'cg-title';
  title.textContent = step.title || step.id;
  btn.title = title.textContent;
  btn.setAttribute('aria-label', [meta.textContent,title.textContent,...notes].join('  '));
  btn.append(meta,title);
  if (notes.length) {
    const note = document.createElement('span');
    note.className = 'cg-note';
    note.textContent = notes.join(' · ');
    btn.append(note);
  }
  btn.addEventListener('click', () => onSelect?.(step.id));
  return btn;
}

// Prefer the longest free segment for a branch caption. Skip captions in overlapping
// regions; every action is still labelled explicitly in the node detail view.
function edgeCaption(edge, occupied, English) {
  const text = edge.actions.length > 1 ? String(edge.actions.length)+(English?' branches':' 个分支') : edge.actions[0].label;
  if (!text) return;
  const caption = text.length > 12 ? text.slice(0,11)+'…' : text;
  const w = Array.from(caption).reduce((n,c) => n + (c.codePointAt(0)>255 ? 13 : 8), 6);
  const segments = edge.points.slice(1).map((q,i) => [edge.points[i],q])
    .sort(([a,b],[c,d]) => Math.hypot(c[0]-d[0],c[1]-d[1])-Math.hypot(a[0]-b[0],a[1]-b[1]));
  for (const [a,b] of segments) {
    const x = (a[0]+b[0])/2, y = (a[1]+b[1])/2-5;
    const box = {x:x-w/2, y:y-13, width:w, height:16};
    if (box.x < 0 || box.y < 0 || occupied.some(r => box.x < r.x+r.width && box.x+w > r.x && box.y < r.y+r.height && box.y+16 > r.y)) continue;
    const label = svg('text',{x,y,'text-anchor':'middle',class:'cg-caption'});
    label.textContent = caption;
    occupied.push(box);
    return label;
  }
}

function paintEdges(layer, layout, showCaptions, English, markerId) {
  const fragment = document.createDocumentFragment();
  const occupied = [...layout.nodes.values()];
  const defs = svg('defs'), marker = svg('marker',{id:markerId,viewBox:'0 0 8 8',markerWidth:6,markerHeight:6,refX:7,refY:4,orient:'auto'});
  marker.append(svg('path',{d:'M0 0 L8 4 L0 8 Z',fill:'#79899e'})); defs.append(marker); fragment.append(defs);
  // Bound SVG DOM work for dense historical flows; SVG applies marker-end per path,
  // so preserve each arrow's tip explicitly when combining large sets of paths.
  const dense = layout.edges.length > 512;
  const strokes = [], arrows = [];
  const captions = [];
  for (const edge of layout.edges) {
    const route = roundedPath(edge.points);
    if (dense) {
      strokes.push(route);
      const b = edge.points.at(-1), a = edge.points.findLast(p => p[0] !== b[0] || p[1] !== b[1]);
      if (a) {
        const length = Math.hypot(b[0]-a[0], b[1]-a[1]);
        const dx=(b[0]-a[0])/length, dy=(b[1]-a[1])/length;
        arrows.push('M'+b.join(' ')+'l'+(-6*dx+3*dy)+' '+(-6*dy-3*dx)+'l'+(-6*dy)+' '+(6*dx)+'Z');
      }
    } else {
      const path = svg('path',{d:route,class:'cg-wire','marker-end':'url(#'+markerId+')'});
      path.dataset.source = edge.source; path.dataset.target = edge.target;
      fragment.append(path);
    }
    if (showCaptions && layout.edges.length <= 80) {
      const label = edgeCaption(edge,occupied,English);
      if (label) captions.push(label);
    }
  }
  if (dense) fragment.append(svg('path',{d:strokes.join(''),class:'cg-wire'}),svg('path',{d:arrows.join(''),fill:'#79899e'}));
  fragment.append(...captions);
  layer.replaceChildren(fragment);
}

export function renderCompactGraph(container, graph, options = {}) {
  const topology = graphTopology(graph);
  const mobile = Boolean(options.mobile && !options.zoomed);
  const bands = packLevels(topology.levels,mobile);
  const marker = 'cg-arrow-'+(++graphSerial);
  const viewport = document.createElement('div');
  viewport.className = 'cg-viewport'+(options.zoomed?' cg-zoom':'')+(mobile?' cg-phone':'');
  const area = document.createElement('div'), stage = document.createElement('div');
  area.className = 'cg-area'; stage.className = 'cg-stage';
  const wires = svg('svg',{'aria-hidden':'true',class:'cg-lines'});
  stage.append(wires);
  const cards = new Map();
  for (const [index, step] of topology.steps.entries()) {
    const number = options.stepNumbers?.get(step.id) ?? String(index+1).padStart(2,'0');
    const notes = [];
    // A detail view intentionally supplies only the neighbouring nodes.
    if (!options.selectedId) {
      const en = options.lang === 'en';
      if (topology.unreachable.size && graph.entry === step.id) notes.push(en?'Entry':'流程入口');
      if (topology.unreachable.has(step.id)) notes.push(en?'Unreachable from entry':'未连接至入口');
      if (topology.missingTargets.has(step.id)) notes.push(en?'Missing branch target':'分支目标缺失');
    }
    const button = nodeButton(step,number,options,notes);
    stage.append(button); cards.set(step.id,button);
  }
  area.append(stage); viewport.append(area); container.replaceChildren(viewport);
  let frame = 0, stopped = false;
  function draw() {
    frame = 0;
    if (stopped || !viewport.clientWidth || !viewport.clientHeight) return;
    const width = viewport.clientWidth, height = viewport.clientHeight;
    viewport.classList.toggle('cg-short', mobile && height < 390);
    for (const band of bands) for (const id of band)
      cards.get(id).style.width = (mobile ? mobileWidth(band.length,width) : 202)+'px';
    const measured = new Map([...cards].map(([id,el]) => [id,el.offsetHeight]));
    const layout = arrangeGraph(topology,{mobile,width,height,measured});
    const scale = options.zoomed ? 1 : Math.min(1, width/layout.width, height/layout.height);
    // Extend touch hitboxes into the free gutter when fit-to-screen scales the drawing.
    // Six logical pixels leaves room between neighbouring hits even at the closest pitch.
    const shortest = Math.min(...measured.values(), 10000);
    const hitInset = Math.max(0, Math.min(6, (44 / scale - shortest) / 2));
    viewport.style.setProperty('--cg-hit-inset', -hitInset+'px');
    area.style.width = Math.min(1e7,layout.width*scale)+'px'; area.style.height = layout.height*scale+'px';
    stage.style.width = layout.width+'px'; stage.style.height = layout.height+'px';
    stage.style.transform = 'scale('+scale+')';
    wires.setAttribute('viewBox','0 0 '+layout.width+' '+layout.height);
    for (const n of layout.nodes.values()) {
      const button=cards.get(n.id);
      button.style.left=n.x+'px'; button.style.top=n.y+'px';
    }
    paintEdges(wires,layout,!mobile,options.lang==='en',marker);
    viewport.dataset.fit = String(scale);
  }
  function schedule() { if (!stopped && !frame) frame = requestAnimationFrame(draw); }
  const observer = new ResizeObserver(schedule);
  observer.observe(viewport);
  for (const el of cards.values()) observer.observe(el);
  document.fonts?.ready.then(schedule);
  draw();
  return () => { stopped=true; observer.disconnect(); cancelAnimationFrame(frame); viewport.remove(); };
}
