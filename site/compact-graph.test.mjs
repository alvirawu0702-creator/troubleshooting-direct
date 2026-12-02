import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { graphTopology, arrangeGraph, shouldPreferDirectory } from './owner/compact-graph.js';

const sample = JSON.parse(readFileSync(new URL('../samples/alarm-14.json',import.meta.url),'utf8').replace(/^\uFEFF/, ''));
const pathStep = (id, ...targets) => ({id,title:id,actions:targets.map((target,i) => ({id:'a'+i,type:'continue',label:'Next',target}))});
const cyclic = {entry:'a',steps:[pathStep('a','b','c'),pathStep('b','c','b'),pathStep('c','a','e'),pathStep('e'),pathStep('orphan')]};

test('the release sample retains separate same-title stops, same-target actions and service actions', () => {
  const t = graphTopology(sample);
  assert.equal(t.steps.length,11);
  assert.equal(t.edges.length,15);
  assert.equal(t.edges.reduce((n,e)=>n+e.actions.length,0),18);
  assert.equal(t.links.get('observed').get('observed-stop').actions.length,3);
  assert.notEqual(t.steps.find(s=>s.id==='observed-stop'),t.steps.find(s=>s.id==='support'));
  assert.equal(shouldPreferDirectory(sample,375),true);
  assert.equal(shouldPreferDirectory(sample,1280),false);
});

function checkLayout(graph,mobile,width,height) {
  const t=graphTopology(graph);
  const measured=new Map(graph.steps.map((s,i)=>[s.id,i%4===3?96:68]));
  const layout=arrangeGraph(t,{mobile,width,height,measured});
  assert.equal(layout.nodes.size,graph.steps.length);
  const nodes=[...layout.nodes.values()];
  for (const [i,n] of nodes.entries()) {
    assert.ok(n.width>=(mobile?100:200) && n.height>=68);
    for (const b of nodes.slice(i+1))
      assert.ok(n.x+n.width<=b.x || b.x+b.width<=n.x || n.y+n.height<=b.y || b.y+b.height<=n.y,'overlapping nodes');
  }
  for (const e of layout.edges) {
    for (const [i,[x,y]] of e.points.entries()) {
      assert.ok(x>=0 && y>=0 && x<=layout.width && y<=layout.height, e.source+' to '+e.target+' overflows');
      if (i===0) continue;
      const [px,py]=e.points[i-1];
      for (const n of nodes) {
        const inside= px===x ?
          x>n.x && x<n.x+n.width && Math.max(py,y)>n.y && Math.min(py,y)<n.y+n.height :
          y>n.y && y<n.y+n.height && Math.max(px,x)>n.x && Math.min(px,x)<n.x+n.width;
        assert.equal(inside,false,'line '+e.source+' to '+e.target+' crosses '+n.id);
      }
    }
  }
  return layout;
}
test('cards, links, return loops and orphans fit the mobile canvas and avoid cards', () => {
  for (const g of [sample,cyclic]) for (const width of [320,375,402]) checkLayout(g,true,width,520);
  checkLayout(sample,false,1500,640);
  checkLayout(cyclic,false,1500,640);
});

test('full capacity traversal terminates, including links back to the entry', () => {
  const steps=Array.from({length:512},(_,i)=>pathStep('s'+i,'s'+((i+1)%512), 's0'));
  const t=graphTopology({steps,entry:'s0'});
  const layout=arrangeGraph(t,{mobile:true,width:320,height:500});
  assert.equal(layout.nodes.size,512);
  assert.equal(layout.edges.length,1023);
  assert.ok(Number.isFinite(layout.width) && Number.isFinite(layout.height));
});

test('disconnected components and missing references remain distinct from valid branches', () => {
  const graph = {entry:'a',steps:[pathStep('a','b','missing'),pathStep('b'),pathStep('other','leaf'),pathStep('leaf')]};
  const t = graphTopology(graph);
  assert.deepEqual([...t.unreachable],['other','leaf']);
  assert.deepEqual(t.missingTargets.get('a').map(a=>a.id),['a1']);
  assert.ok(!t.links.get('a').has('missing'));
  assert.ok(shouldPreferDirectory(graph,402));
  assert.ok(shouldPreferDirectory(graph,1280));
});

test('cycles at any root default to the directory on both screen sizes; DAG merges remain ordinary paths', () => {
  const graph=(...steps)=>({entry:'a',steps});
  for (const g of [
    graph(pathStep('a','a')),
    graph(pathStep('a','b'),pathStep('b','a')),
    graph(pathStep('a'),pathStep('other','loop'),pathStep('loop','other'))
  ]) {
    assert.equal(graphTopology(g).hasCycle,true);
    for(const width of [402,1440]) assert.equal(shouldPreferDirectory(g,width),true);
  }
  const diamond=graph(pathStep('a','b','c'),pathStep('b','end'),pathStep('c','end'),pathStep('end'));
  assert.equal(graphTopology(diamond).hasCycle,false);
  for(const width of [402,1440]) assert.equal(shouldPreferDirectory(diamond,width),false);
  for(const anomalous of [graph(pathStep('a','missing')),graph(pathStep('a'),pathStep('island'))])
    assert.equal(shouldPreferDirectory(anomalous,1440),true);
});
