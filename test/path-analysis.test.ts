import {randomUUID} from 'node:crypto';
import assert from 'node:assert/strict';
import test from 'node:test';
import {testDb} from './test-db.ts';
import {migrate} from '../src/db.ts';
import {ingestEvents} from '../src/analytics.ts';
import {pathCatalog,pathReport} from '../src/path-report.ts';
import {engineerView,resolveStep,validAnalyticsOutcome,type Answer,type FlowGraph,type Step} from '../src/graph.ts';

const step=(id:string,kind:Step['kind'],actions:Step['actions']=[],outcome?:'unsuccessful'):Step=>({
  id,kind,title:id,body:id,actor:'owner',scope:'general',actions,analyticsOutcome:outcome,customButtons:true
});
const graph:FlowGraph={title:'Example',description:'Example',applicability:'Example',language:'en',entry:'start',
  service:{ticket:'',store:''},steps:[
    step('start','step',[{id:'left',type:'continue',label:'First way',target:'joined'},
      {id:'right',type:'continue',label:'Second way',target:'joined'},
      {id:'bad',type:'continue',label:'Cannot fix',target:'assistance'},
      {id:'leave',type:'purchase',label:'Purchase'}]),
    step('joined','step',[{id:'finish',type:'continue',label:'Finish',target:'done'}]),
    step('done','complete'),step('assistance','stop',[],'unsuccessful')
  ]};

test('published attempt analytics: ordered choices, confirmed deliveries, separate outcomes, version/tenant and drill scope',async t=>{
  const db=await testDb();t.after(()=>db.close());await migrate(db);
  await db.query("INSERT INTO flow(id,slug,service_links) VALUES('f','flow','{}')");
  for(const [r,tenant] of [['live','A'],['older','A'],['private','B']]) {
    await db.query('INSERT INTO draft(id,flow_id,source_id,owner_id,graph) VALUES($1,\'f\',\'test\',\'staff\',$2)',[r,JSON.stringify(graph)]);
    await db.query(`INSERT INTO review(id,draft_id,flow_id,revision,source_id,graph,reviewers,submitter,state,expected_epoch,tenant_key)
      VALUES($1,$1,'f',1,'test',$2,'[]','staff','published',1,$3)`,[r,JSON.stringify(graph),tenant]);
    await db.query("INSERT INTO flow_release(id,flow_id,review_id,summary,graph,summary_hash,graph_hash) VALUES($1,'f',$1,$2,$3,'s','g')",
      [r,JSON.stringify({title:graph.title,language:'en',seriesCodes:['K135']}),JSON.stringify(graph)]);
  }
  await db.query("UPDATE flow SET active_release_id='live' WHERE id='f'");
  const ctx={loadRelease:async()=>({graph,flowId:'f'}),clientKey:'integration'};
  const t0=new Date().toISOString(); // All event timestamps can coincide during a rapid tap.
  const events:any[]=[];
  const createAttempt=()=>{
    const attempt_id=randomUUID();let seq=0;
    return (name:string,answers:Answer[]=[],action?:string,via?:string)=>{
      const view=resolveStep(graph,answers),onFlow=name.startsWith('flow_');
      const event={event_id:randomUUID(),session_id:attempt_id,attempt_id,seq:++seq,time:t0,flow_id:'f',release_id:'live',name,
        ...(onFlow?{}:{step_id:view.stepId,answers}),...(action?{action_id:action}:{}),
        ...(name==='step_view'?{view_kind:view.kind}:{}),...(via?{via_event_id:via}:{})};
      events.push(event);return event.event_id;
    };
  };
  const success=createAttempt(),failure=createAttempt(),abandon=createAttempt(),discarded=createAttempt();
  const left=[{stepId:'start',actionId:'left'}],right=[{stepId:'start',actionId:'right'}],bad=[{stepId:'start',actionId:'bad'}];
  success('flow_open');success('flow_start');success('step_view');
  const first=success('action_click',[],'left');success('step_view',left,undefined,first);
  const finish=success('action_click',left,'finish');
  success('step_view',[...left,{stepId:'joined',actionId:'finish'}],undefined,finish);
  success('nav_click',[...left,{stepId:'joined',actionId:'finish'}],'back');success('step_view');
  const repeated=success('action_click',[],'left');success('step_view',left,undefined,repeated);
  const other=success('action_click',[],'bad');success('step_view',bad,undefined,other);
  failure('flow_open');failure('flow_start');failure('step_view');
  const failed=failure('action_click',[],'bad');failure('step_view',bad,undefined,failed);failure('nav_click',bad,'restart');
  abandon('flow_open');abandon('flow_start');abandon('step_view');abandon('action_click',[],'right');
  // Unlinked destination views do not credit a button delivery; back/refresh can still record a reached node.
  abandon('step_view',right);
  discarded('flow_open');discarded('flow_start');discarded('step_view');
  const saved=await ingestEvents(db,{traffic:'public',events:[...events].reverse()},ctx);
  assert.equal(saved.accepted,events.length);
  assert.equal((await ingestEvents(db,{events:[events[0]]},ctx)).duplicates,1);
  assert.equal((await ingestEvents(db,{events:[events[0]],traffic:'test'},ctx)).excluded,1);
  await assert.rejects(ingestEvents(db,{events:[{...events[2],view_kind:'complete'}]},ctx),{status:422});
  const catalog=await pathCatalog(db,'A');
  assert.deepEqual(catalog.articles[0].versions.map(v=>v.id).sort(),['live','older']);
  assert.equal(catalog.articles[0].versions[0].active,true);
  const filters=new URLSearchParams({flowId:'f',releaseId:'live',days:'7'}),out=await pathReport(db,'A',filters);
  assert.equal(out.from.length,10);assert.equal(out.timezone,'Asia/Shanghai');
  const {stats}=out;
  assert.deepEqual([stats.opens,stats.starts,stats.completed,stats.unsuccessful,stats.clicksTotal],[4,4,1,1,6]);
  assert.deepEqual(stats.steps.start.actions.left,{first:1,attempts:1,clicks:2,arrived:1});
  assert.deepEqual(stats.steps.start.actions.bad,{first:1,attempts:2,clicks:2,arrived:1});
  assert.deepEqual(stats.steps.start.actions.right,{first:1,attempts:1,clicks:1,arrived:0});
  assert.equal(stats.steps.start.actions.leave.arrived,null);
  assert.equal(stats.steps.start.miss,1);assert.equal(stats.steps.joined.reached,2);
  assert.deepEqual(stats.nav.map(n=>n.actionId).sort(),['back','restart']);
  filters.set('path',JSON.stringify(left));
  const drill=await pathReport(db,'A',filters);
  assert.equal(drill.stats.steps.joined.reached,1);assert.equal(drill.stats.steps.joined.actions.finish.arrived,1);
  filters.set('path',JSON.stringify(right));assert.equal((await pathReport(db,'A',filters)).stats.steps.joined.reached,0);
  filters.delete('path');filters.set('releaseId','older');assert.equal((await pathReport(db,'A',filters)).stats.opens,0);
  filters.set('releaseId','private');await assert.rejects(pathReport(db,'A',filters),{status:404});
});

test('explicit unsuccessful outcome survives release projection and only applies to an actual terminal',()=>{
  const projected=engineerView(graph);
  assert.equal(projected.steps.at(-1)?.analyticsOutcome,'unsuccessful');
  assert.equal(resolveStep(projected,[{stepId:'start',actionId:'bad'}]).analyticsOutcome,'unsuccessful');
  const invalid={...graph.steps[0],analyticsOutcome:'unsuccessful'};
  assert.equal(validAnalyticsOutcome(invalid),false);
  const paused={...graph,steps:graph.steps.map(s=>s.id==='assistance'?{...s,requiredMediaUnavailable:true as const}:s)};
  assert.equal(resolveStep(paused,[{stepId:'start',actionId:'bad'}]).analyticsOutcome,undefined);
});
