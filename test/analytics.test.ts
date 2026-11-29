import {testDb} from './test-db.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {migrate} from '../src/db.ts';
import {ingestEvents,pruneEvents,report} from '../src/analytics.ts';
import type {FlowGraph} from '../src/graph.ts';

test('Shanghai date-range UV, 100/60/65 funnel, anonymous sessions and valid resolution',async t=>{
  const db=await testDb();
  t.after(()=>db.close());
  await migrate(db);
  const evidence={editor:'reviewer-test',note:'synthetic observation for integration test'};
  const graph:FlowGraph={title:'Test',description:'Test',applicability:'Test',entry:'observe',
    service:{ticket:'https://service.example/ticket',store:'https://service.example/store'},steps:[
      {id:'observe',kind:'step',actor:'owner',scope:'general',title:'Observe',body:'Observe the test indicator',evidence,actions:[
        {id:'still-on',label:'Still on',type:'ticket'},{id:'checked',label:'Checked',type:'continue',target:'confirm',evidence,sets:{complete:'confirmed'}}]},
      {id:'confirm',kind:'step',actor:'owner',scope:'general',title:'Confirm',body:'Confirm',evidence,actions:[
        {id:'complete',label:'Completed',type:'resolved',target:'done',evidence}]},
      {id:'done',kind:'resolved',actor:'owner',scope:'general',title:'Done',body:'Done',evidence,actions:[],
        end:{approved:true,requires:{complete:'confirmed'},evidence}}]};
  const context={clientKey:'test-socket',loadRelease:async(id:string)=>{
    assert.equal(id,'r');return {flowId:'f',graph};
  }};
  const now=new Date(),day=new Date(+now+8*3600000).toISOString().slice(0,10);
  const yesterday=new Date(+now+8*3600000-86400000).toISOString().slice(0,10);
  const events:any[]=[];
  const template={time:now.toISOString(),flow_id:'f',release_id:'r',step_id:'observe',session_id:randomUUID()};
  for(let i=0;i<100;i++) {
    const e={...template,visitor_id:randomUUID(),session_id:randomUUID()};
    events.push({...e,event_id:randomUUID(),name:'step_view'});
    if (i<60) events.push({...e,event_id:randomUUID(),name:'action_click',action_id:'still-on'});
    if (i<5) events.push({...e,event_id:randomUUID(),name:'action_click',action_id:'still-on'});
  }
  for(let i=0;i<events.length;i+=40) await ingestEvents(db,{events:events.slice(i,i+40)},context);
  const retry=await ingestEvents(db,{events:events.slice(0,1)},context);
  assert.equal(retry.duplicates,1);
  const fake={...events[0],event_id:randomUUID(),name:'resolved'};
  await assert.rejects(ingestEvents(db,{events:[fake]},context),{status:422});
  await assert.rejects(ingestEvents(db,{events:[{...events[1],action_id:'nonexistent'}]},context),{status:422});
  await assert.rejects(ingestEvents(db,{events:[{...events[0],flow_id:'other'}]},context),{status:422});
  await ingestEvents(db,{events:[{...fake,step_id:'done',answers:[{stepId:'observe',actionId:'checked'},{stepId:'confirm',actionId:'complete'}]}]},context);
  const open={...events[0],event_id:randomUUID(),step_id:null,name:'flow_open'};
  await ingestEvents(db,{events:[open,{...open,event_id:randomUUID(),time:yesterday+'T23:59:00+08:00'},
    {...open,event_id:randomUUID(),visitor_id:null,session_id:randomUUID()}]},context);
  const excluded=await ingestEvents(db,{events:[events[0]],traffic:'review'},context);
  assert.equal(excluded.excluded,1);
  const out=await report(db,{from:yesterday,to:day,flowId:'f'});
  assert.equal(out.summary.open_visitors,1);
  assert.equal(out.summary.opens,3);
  assert.equal(out.summary.session_only_opens,1);
  assert.equal(out.summary.resolved_sessions,1);
  assert.equal(out.steps[0].reached_visitors,100);
  const [button]=out.buttons;
  assert.deepEqual([button.reached_and_clicked,button.click_visitors,button.clicks,button.click_rate],[60,60,65,0.6]);
  await db.query("UPDATE flow_event SET event_time=now()-interval '99 days'");
  await pruneEvents(db);
  assert.equal((await db.query('SELECT count(*)::int n FROM flow_event')).rows[0].n,0);
});
