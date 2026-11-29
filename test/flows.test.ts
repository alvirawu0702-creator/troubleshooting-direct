import {testDb,testService} from './test-db.ts';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, before, test } from 'node:test';
import { migrate } from '../src/db.ts';
import type { Db } from '../src/db.ts';
import { changeRelease, configureFlow, createDraft, decide, publish, readable, saveDraft, submit } from '../src/flows.ts';
import { jobHandler } from '../src/tasks.ts';
import { PathError, preflight, resolveStep, type Action, type FlowGraph } from '../src/graph.ts';
import {defaultServiceLinks} from '../src/service-defaults.ts';
import {listSeriesFlows,releaseLanguage} from '../src/field-guide-series.ts';

let db: Db;
const sample: FlowGraph = JSON.parse(readFileSync(new URL('../samples/alarm-14.json',import.meta.url),'utf8'));
const reviewers = ['reviewer-a','reviewer-b'];
const status = (n: number) => (e: unknown) => (e as {status?: number}).status === n;
before(async () => {
  // Each suite runs in its own database or temporary schema.
  db = await testDb();
  await migrate(db);
  await db.query("INSERT INTO auth_members VALUES ('org','reviewer-a',ARRAY['reviewer'],true), ('org','reviewer-b',ARRAY['reviewer'],true), ('org','editor',ARRAY['editor'],true), ('org','admin',ARRAY['admin'],true)");
  await db.query(`INSERT INTO knowledge_imports(id,created_by,request_key,kind,title,source_key,source_hash,filename,state,blocks)
    VALUES ('original','editor','fixture','text','测试原文','source/test','test','sample.txt','ready',$1)`,[
      JSON.stringify([{id:'b1',text:'验收样本的模拟观察结果',kind:'paragraph'}])
  ]);
});
after(async () => { await db?.close(); });

function newFlow(slug: string) {
  return configureFlow(db,'admin',{slug,service:testService},'org');
}
async function newDraft(flowId:string, label:string) {
  return createDraft(db,'editor',flowId,{graph:{...sample,title:label},sourceId:'original'},'org');
}
async function approval(flowId:string,label:string) {
  const draft=await newDraft(flowId,label);
  const review=await submit(db,draft.id,'editor',{revision:draft.revision,reviewers},'org');
  await decide(db,review.id,reviewers[0],{revision:review.revision,decision:'approved'},'org');
  return review;
}
async function pointer(flowId:string) {
  return (await db.query('SELECT active_release_id,epoch FROM flow WHERE id=$1',[flowId])).rows[0];
}

test('系列目录按已审核版本的语种分组，未保存或待审的语种修改不影响已发布目录',async()=>{
  const flow=await newFlow('bilingual-versions'),code='K145';
  const initial=await createDraft(db,'editor',flow.id,{sourceId:'original',graph:{...sample,seriesCodes:[code]}},'org');
  assert.equal(initial.graph.language,'zh');
  await assert.rejects(saveDraft(db,initial.id,{revision:initial.revision,graph:{...initial.graph,language:'broken_tag'}},'editor','org'),{status:422});
  let draft=await saveDraft(db,initial.id,{revision:initial.revision,graph:{...initial.graph,language:'en-US'}},'editor','org');
  assert.equal(draft.graph.language,'en');
  const {language,...oldClient}=draft.graph;
  draft=await saveDraft(db,initial.id,{revision:draft.revision,graph:oldClient},'editor','org');
  assert.equal(draft.graph.language,language);
  async function submitVersion(version:any){
    return submit(db,version.id,'editor',{revision:version.revision,reviewers},'org');
  }
  async function publishVersion(review:any){
    await decide(db,review.id,reviewers[0],{revision:review.revision,decision:'approved'},'org');
    return publish(db,review.id);
  }
  const english=await publishVersion(await submitVersion(draft));
  const first=await listSeriesFlows(db,code);
  assert.equal(first.language,'en');
  assert.deepEqual(first.flows,[{title:sample.title,releaseId:english.id,slug:flow.slug,language:'en'}]);
  assert.deepEqual((await listSeriesFlows(db,code,'zh')).flows,[]);
  const clone=await createDraft(db,'editor',flow.id,{fromReleaseId:english.id},'org');
  assert.equal(clone.graph.language,'en');
  const changed=await saveDraft(db,clone.id,{revision:clone.revision,graph:{...clone.graph,language:'zh-Hans'}},'editor','org');
  const pending=await submitVersion(changed);
  assert.deepEqual(await listSeriesFlows(db,code),first);
  const chinese=await publishVersion(pending);
  assert.deepEqual((await listSeriesFlows(db,code)).flows,[]);
  assert.equal((await listSeriesFlows(db,code,'zh')).flows[0].releaseId,chinese.id);
  assert.equal((await readable(db,english.id)).graph.language,'en');
  // Legacy snapshots can have no tags, localized step text under a model-code title,
  // or explicitly tagged third languages. Only EN and ZH enter the public directory.
  assert.equal(releaseLanguage({title:'MAX G3'},{steps:sample.steps}),'zh');
  assert.equal(releaseLanguage({title:'MAX G3'},{description:'Check the display and stop if the warning is present.'}),'en');
  assert.equal(releaseLanguage({title:'MAX G3'},{language:'und'}),'und');
  assert.equal(releaseLanguage({language:'fr-FR'},{language:'en'}),'fr');
  await assert.rejects(listSeriesFlows(db,code,'fr'),{status:422});
});
async function change(flowId:string,action:'withdraw'|'rollback'|'offline',params:object={}) {
  const {active_release_id,epoch}=await pointer(flowId);
  return changeRelease(db,'admin',flowId,action,{reason:'验收测试',expectedActiveId:active_release_id,epoch,...params},'org');
}

test('工具步骤保存多个 SKU，发布后购买链接和排障答案分别处理', async () => {
  const flow=await newFlow('sku-purchases');
  const draft=await newDraft(flow.id,'准备工具');
  const graph:FlowGraph=structuredClone(draft.graph);
  const step=graph.steps.find(s=>s.id===graph.entry)!;
  const tool:Action={id:'buy-tool',label:'购买工具',type:'purchase',sku:'TOOL-12',url:'https://shop.fleet.internal/tool'};
  const part:Action={id:'buy-part',label:'购买适配配件',type:'purchase',sku:'PART-G3',url:'https://shop.fleet.internal/part'};
  step.actions.unshift(tool);
  step.actions.push(part);
  const saved=await saveDraft(db,draft.id,{revision:draft.revision,graph},'editor','org');
  const review=await submit(db,draft.id,'editor',{revision:saved.revision,reviewers},'org');
  await decide(db,review.id,reviewers[0],{revision:review.revision,decision:'approved'},'org');
  const release=await publish(db,review.id);
  const frozen=(await readable(db,release.id)).graph;
  const page=resolveStep(frozen,[]);
  assert.deepEqual(page.actions.slice(-2),[tool,part]);
  assert.throws(()=>resolveStep(frozen,[{stepId:step.id,actionId:tool.id}]),PathError);
  assert.equal(resolveStep(frozen,[{stepId:step.id,actionId:'switch-yes'}]).stepId,'model');
  for (const invalid of [{sku:' '},{url:'http://shop.example.com/part'},{url:'https:shop.example.com'},{url:'https://user@shop.example.com/part'}]) {
    step.actions[step.actions.length-1]={...part,...invalid};
    assert.ok(preflight(graph).some(issue=>issue.code==='purchase' && issue.stepId===step.id));
  }
  step.actions=[tool];
  assert.ok(preflight({...graph,steps:[step]}).some(issue=>issue.code==='outlet'));
  assert.equal(resolveStep(graph,[]).kind,'stop');
  step.customButtons=true;
  assert.deepEqual(preflight({...graph,steps:[step]}),[]);
  assert.deepEqual(resolveStep(graph,[]).actions,[tool]);
});

test('保存发布后，停止步骤的自定义跳转、专属工单、免 SKU 配件及主动清空的页尾均可重放',async()=>{
  const flow=await newFlow('custom-step-footers');
  const draft=await newDraft(flow.id,'步骤按钮验收');
  const evidence={editor:'editor',note:'按钮配置验收'};
  const base={kind:'stop' as const,actor:'owner' as const,scope:'general' as const,body:'阅读说明',evidence};
  const ticket={id:'custom-case',label:'申请返修',type:'ticket' as const,url:testService.ticket+'/custom'};
  const store={id:'custom-branch',label:'附近维修点',type:'store' as const,url:testService.store+'/120'};
  const part={id:'new-part',label:'购买配件',type:'purchase' as const,url:'https://shop.fleet.internal/part'};
  const graph:FlowGraph={...draft.graph,entry:'choices',steps:[
    {...base,id:'choices',title:'第一步',customButtons:true,actions:[
      {...part},{id:'jump',type:'continue',label:'查看结果',target:'result',evidence},ticket,store,
      {id:'global-case',type:'ticket',label:'通用服务'}]},
    {...base,id:'result',title:'结果',customButtons:true,actions:[]}
  ]};
  const saved=await saveDraft(db,draft.id,{revision:draft.revision,graph},'editor','org');
  const approval=await submit(db,draft.id,'editor',{revision:saved.revision,reviewers},'org');
  await decide(db,approval.id,reviewers[0],{revision:approval.revision,decision:'approved'},'org');
  const release=await publish(db,approval.id);
  const frozen=(await readable(db,release.id)).graph;
  const view=resolveStep(frozen,[]);
  assert.deepEqual(view.actions.at(-1),part);
  assert.equal(resolveStep(frozen,[{stepId:'choices',actionId:'custom-case'}]).url,ticket.url);
  assert.equal(resolveStep(frozen,[{stepId:'choices',actionId:'custom-branch'}]).url,store.url);
  assert.equal(resolveStep(frozen,[{stepId:'choices',actionId:'global-case'}]).url,flow.service_links.ticket);
  assert.deepEqual(resolveStep(frozen,[{stepId:'choices',actionId:'jump'}]).actions,[]);
  assert.throws(()=>resolveStep(frozen,[{stepId:'choices',actionId:'new-part'}]),PathError);
  for(const url of ['javascript:alert(1)','https://user@repair.example.org','http://repair.example.org']) {
    ticket.url=url;
    assert.ok(preflight(graph).some(i=>i.code==='ticket_url'));
  }
});

test('只需填写会展示的服务地址，专属门店链接经送审冻结，中性完成可独立发布',async()=>{
  const flow=await configureFlow(db,'admin',{slug:'review-service-links',service:{ticket:'',store:''}},'org');
  const draft=await newDraft(flow.id,'工单门店核对');
  const evidence={editor:'editor',note:'测试步骤'},base={actor:'owner' as const,scope:'general' as const,body:'结束本次排障',evidence};
  const graph:FlowGraph={...draft.graph,entry:'start',steps:[
    {...base,id:'start',kind:'step',title:'操作',actions:[
      {id:'done',type:'continue',label:'完成',target:'end',evidence},
      {id:'open-store',type:'store',label:'查看门店',url:'https://service.invalid/shops'}]},
    {...base,id:'end',kind:'complete',title:'排障完成',actions:[]}
  ]};
  const saved=await saveDraft(db,draft.id,{revision:draft.revision,graph},'editor','org');
  const submitted=await submit(db,draft.id,'editor',{revision:saved.revision,reviewers},'org');
  await decide(db,submitted.id,reviewers[0],{decision:'returned',revision:saved.revision,reason:'更正门店链接'},'org');
  const old=resolveStep(saved.graph,[]).actions.find(a=>a.type==='store');
  assert.equal(old?.url,undefined);assert.equal(old?.linkState,'demo');
  graph.steps[0].actions[1].url=testService.store+'/custom';
  const edit=await saveDraft(db,draft.id,{revision:saved.revision+1,graph},'editor','org');
  const review=await submit(db,draft.id,'editor',{revision:edit.revision,reviewers},'org');
  await decide(db,review.id,reviewers[0],{revision:review.revision,decision:'approved'},'org');
  const release=await publish(db,review.id),frozen=(await readable(db,release.id)).graph;
  assert.deepEqual(frozen.service,{ticket:'',store:''});
  assert.equal(resolveStep(frozen,[]).actions.find(a=>a.type==='store')?.url,testService.store+'/custom');
  const completed=resolveStep(frozen,[{stepId:'start',actionId:'done'}]);
  assert.equal(completed.kind,'complete');assert.deepEqual(completed.actions,[]);
  assert.ok(!Object.hasOwn(completed,'end'));
});

test('普通步骤的同地址、无 SKU 配件按钮按各自的 ID 保存及删除',async()=>{
  const flow=await newFlow('separate-part-links'),draft=await newDraft(flow.id,'配件链接');
  const graph:FlowGraph=structuredClone(draft.graph);
  const step=graph.steps.find(s=>s.id===graph.entry)!;
  const peer=graph.steps.find(s=>s.id==='model')!;
  const part={label:'购买配件',type:'purchase' as const,url:'https://shop.example.org/common'};
  step.actions.push({...part,id:'part-one'},{...part,id:'part-two'});
  peer.actions.push({...part,id:'part-other'});
  const saved=await saveDraft(db,draft.id,{revision:draft.revision,graph},'editor','org');
  const purchases=(g:FlowGraph,id:string)=>g.steps.find(s=>s.id===id)!.actions.filter(a=>a.type==='purchase').map(a=>a.id);
  assert.deepEqual(purchases(saved.graph,step.id),['part-one','part-two']);
  step.actions=step.actions.filter(a=>a.id!=='part-one');
  const edited=await saveDraft(db,draft.id,{revision:saved.revision,graph},'editor','org');
  assert.deepEqual(purchases(edited.graph,step.id),['part-two']);
  assert.deepEqual(purchases(edited.graph,peer.id),['part-other']);
});

test('已配置的购买按钮继承冻结的配件目录，专属 SKU 页优先，历史两字段配置保留目录',async()=>{
  const flow=await configureFlow(db,'admin',{slug:'part-directory',service:defaultServiceLinks},'org');
  const twoFields=await configureFlow(db,'admin',{service:{ticket:defaultServiceLinks.ticket,store:defaultServiceLinks.store}},'org',flow.id);
  assert.equal(twoFields.service_links.purchase,defaultServiceLinks.purchase);
  const draft=await newDraft(flow.id,'目录继承');
  assert.ok(draft.graph.steps.every((s:{actions:Action[]})=>s.actions.every(a=>a.type!=='purchase')));
  const entry=draft.graph.steps.find((s:{id:string})=>s.id===draft.graph.entry);
  entry.actions.push({type:'purchase',id:'catalog',label:'购买配件'},
    {type:'purchase',id:'specific',label:'购买指定配件',sku:'BRAKE',url:'https://shop.fleet.internal/item/brake'});
  const saved=await saveDraft(db,draft.id,{revision:draft.revision,graph:draft.graph},'editor','org');
  const review=await submit(db,draft.id,'editor',{revision:saved.revision,reviewers},'org');
  await decide(db,review.id,reviewers[0],{revision:review.revision,decision:'approved'},'org');
  const release=await publish(db,review.id);
  const next=await configureFlow(db,'admin',{service:{purchase:'https://shop.fleet.internal/catalog'}},'org',flow.id);
  assert.equal(next.service_links.ticket,defaultServiceLinks.ticket);
  assert.equal(next.service_links.store,defaultServiceLinks.store);
  const frozen=await readable(db,release.id);
  assert.deepEqual(frozen.summary.service,defaultServiceLinks);
  const purchases=resolveStep(frozen.graph,[]).actions.filter(a=>a.type==='purchase');
  assert.deepEqual(purchases.map(a=>[a.id,a.url]),[['catalog',defaultServiceLinks.purchase],['specific','https://shop.fleet.internal/item/brake']]);
  const historical=structuredClone(frozen.graph);
  delete historical.service.purchase;
  assert.equal(resolveStep(historical,[]).actions.find(a=>a.id==='catalog')?.linkState,'missing');
  assert.ok(preflight(historical,undefined,true).some(i=>i.code==='purchase'));
});

test('同一扫描仪工具清单的两条入口同步购买按钮，保留各自判断及去向',async()=>{
  const flow=await newFlow('shared-scanner-tools');
  const evidence={editor:'editor',note:'审核员给定的扫描仪门控测试样例'};
  const makeStep=(id:string,sourceBlockIds:string[],role='tools')=>({id,gateRole:role,kind:'step',actor:'owner',scope:'general',
    title:'备齐标尺和灰卡',body:'请备齐标尺和灰卡。',sourceBlockIds,evidence,
    actions:[{id:id+'-yes',label:'已备齐',type:'continue',target:id+'-procedure',evidence},{id:id+'-no',label:'稍后继续',type:'ticket'}]});
  const steps=[makeStep('reel',['tools','list']),makeStep('focus',['tools','list']),makeStep('other',['different']),
    makeStep('reversed',['list','tools']),makeStep('custom',['tools','list'],'custom')];
  const start={...steps[0],id:'start',gateRole:undefined,title:'选择待检部位',sourceBlockIds:[],actions:steps.map(s=>({
    id:'go-'+s.id,label:s.id,type:'continue',target:s.id,evidence}))};
  const ends=steps.map(s=>({...s,id:s.id+'-procedure',gateRole:undefined,kind:'stop',actions:[]}));
  const graph={...structuredClone(sample),steps:[...steps,start,...ends],entry:'start'};
  let draft=await createDraft(db,'editor',flow.id,{graph,sourceId:'original'},'org');
  const save=async(g:any)=>{draft=await saveDraft(db,draft.id,{graph:g,revision:draft.revision},'editor','org');};
  const items=(s:{actions:Action[]})=>s.actions.filter(a=>a.type==='purchase');
  const buy=(id:string,sku:string)=>({id,type:'purchase',sku,label:'购买'+sku,url:'https://shop.fleet.internal/'+sku});
  let edit=structuredClone(draft.graph);
  edit.steps[0].actions.push(buy('ruler','RULER'),buy('card','CARD'));
  await save(edit);
  assert.deepEqual(items(draft.graph.steps[1]).map(b=>b.sku),['RULER','CARD']);
  const peerCardId=items(draft.graph.steps[1])[1].id;
  assert.notEqual(peerCardId,'card');
  for (const [i,s] of steps.entries()) {
    assert.deepEqual(draft.graph.steps[i].actions.filter((a:Action)=>a.type!=='purchase'),s.actions);
    if(i>=2) assert.equal(items(draft.graph.steps[i]).length,0);
  }
  edit=structuredClone(draft.graph);
  edit.steps[1].actions=edit.steps[1].actions.filter((a:Action)=>a.sku!=='RULER');
  Object.assign(items(edit.steps[1])[0],{sku:'CARD-V2',url:'https://shop.fleet.internal/card2'});
  await save(edit);
  assert.deepEqual(items(draft.graph.steps[0]).map(a=>[a.id,a.sku,a.url]),[['card','CARD-V2','https://shop.fleet.internal/card2']]);
  assert.equal(items(draft.graph.steps[1])[0].id,peerCardId);
  const conflict=structuredClone(draft.graph);
  items(conflict.steps[0])[0].label='去采购';
  items(conflict.steps[1])[0].label='查看商品';
  await assert.rejects(save(conflict),status(409));
  const stored=(await db.query('SELECT revision,graph FROM draft WHERE id=$1',[draft.id])).rows[0];
  assert.equal(stored.revision,draft.revision);assert.deepEqual(stored.graph,draft.graph);
  edit=structuredClone(stored.graph);
  for (const step of edit.steps.slice(0,2)) step.actions.push(buy('same-pasted-id','SLEEVE'));
  await save(edit);
  const ids=draft.graph.steps.flatMap((s:{actions:Action[]})=>s.actions.map(a=>a.id));
  assert.equal(new Set(ids).size,ids.length);
  edit=structuredClone(draft.graph);
  edit.steps[0].actions=edit.steps[0].actions.filter((a:Action)=>a.type!=='purchase');
  edit.steps[2].actions.push(buy('separate','FILM'));
  await save(edit);
  assert.deepEqual(items(draft.graph.steps[1]),[]);
  assert.deepEqual(items(draft.graph.steps[2]).map(a=>a.sku),['FILM']);
  assert.deepEqual(preflight(draft.graph),[]);
});

test('草稿乐观锁、冻结与并发决定：只允许一笔决定及其副作用', async () => {
  const f=await newFlow('review-race');
  const d=await newDraft(f.id,'报警观察');
  const saved=await saveDraft(db,d.id,{revision:d.revision,graph:{...sample,title:'修订后的图'}},'editor','org');
  await assert.rejects(saveDraft(db,d.id,{revision:d.revision,graph:sample},'editor','org'),status(409));
  await assert.rejects(submit(db,d.id,'editor',{revision:saved.revision,reviewers:[]},'org'),status(422));
  const review=await submit(db,d.id,'editor',{revision:saved.revision,reviewers},'org');
  await assert.rejects(saveDraft(db,d.id,{revision:saved.revision,graph:sample},'editor','org'),status(409));
  await assert.rejects(decide(db,review.id,'outsider',{revision:review.revision,decision:'approved'},'org'),status(403));
  const decisions=await Promise.allSettled(reviewers.map(actor=>decide(db,review.id,actor,{revision:review.revision,decision:'approved'},'org')));
  assert.equal(decisions.filter(x=>x.status==='fulfilled').length,1);
  assert.equal(decisions.filter(x=>x.status==='rejected' && x.reason.status===409).length,1);
  const winner=(await db.query('SELECT decided_by FROM review WHERE id=$1',[review.id])).rows[0].decided_by;
  await decide(db,review.id,winner,{revision:review.revision,decision:'approved'},'org');
  assert.equal((await db.query("SELECT id FROM job WHERE kind='publish' AND dedup=$1",[review.id])).rows.length,1);
  assert.equal((await db.query("SELECT id FROM audit WHERE action='approved' AND resource=$1",[review.id])).rows.length,1);
});

test('退回恢复编辑，旧审核链接无法通过新稿或新审核单', async () => {
  const f=await newFlow('review-return');
  const d=await newDraft(f.id,'审核初稿');
  const old=await submit(db,d.id,'editor',{revision:d.revision,reviewers},'org');
  await decide(db,old.id,reviewers[0],{revision:old.revision,decision:'returned',reason:'请补充来源'},'org');
  const current=(await db.query('SELECT * FROM draft WHERE id=$1',[d.id])).rows[0];
  assert.equal(current.state,'editing');
  assert.equal(current.revision,d.revision+1);
  const fresh=await submit(db,d.id,'editor',{revision:current.revision,reviewers},'org');
  assert.notEqual(old.id,fresh.id);
  await assert.rejects(decide(db,old.id,reviewers[1],{revision:old.revision,decision:'approved'},'org'),status(409));
  await assert.rejects(decide(db,fresh.id,reviewers[1],{revision:old.revision,decision:'approved'},'org'),status(409));
  assert.equal((await db.query('SELECT state FROM review WHERE id=$1',[fresh.id])).rows[0].state,'pending');
});

// Interrupt a real SQL transaction after both projections were inserted, before the active pointer changes.
function interruptedPublisher(): Db {
  return {...db, tx: fn=>db.tx(tx=>fn({...tx, query:async (sql,params)=>{
    if (sql.startsWith('UPDATE flow SET active_release_id')) throw new Error('simulated-publish-interruption');
    return tx.query(sql,params);
  }}))};
}
test('首次和更新中断均回滚，恢复重试只产生一份完整双端发布', async () => {
  const f=await newFlow('publish-retry');
  let prior: string | null = null;
  for (const title of ['首次发布','更新发布']) {
    const review=await approval(f.id,title);
    await assert.rejects(publish(interruptedPublisher(),review.id),/simulated-publish-interruption/);
    assert.equal((await pointer(f.id)).active_release_id,prior);
    assert.equal((await db.query('SELECT id FROM flow_release WHERE review_id=$1',[review.id])).rows.length,0);
    if (prior) assert.equal((await readable(db,prior)).summary.title,'首次发布');
    const release=await publish(db,review.id);
    assert.equal((await publish(db,review.id)).id,release.id);
    const both=await readable(db,release.id);
    assert.equal(both.graph.title,title); assert.equal(both.summary.title,title);
    assert.equal(both.previous_id,prior);
    assert.equal((await pointer(f.id)).active_release_id,release.id);
    prior=release.id;
  }
});
test('历史会话、指定回滚、历史和活动撤回均强制执行版本约束', async () => {
  const f=await newFlow('withdraw-rollback');
  const a=await publish(db,(await approval(f.id,'A')).id);
  const b=await publish(db,(await approval(f.id,'B')).id);
  const c=await publish(db,(await approval(f.id,'C')).id);
  assert.equal(resolveStep((await readable(db,a.id)).graph,[]).stepId,sample.entry);
  assert.equal((await change(f.id,'rollback',{releaseId:b.id})).activeReleaseId,b.id);
  assert.equal((await change(f.id,'withdraw',{releaseId:a.id})).activeReleaseId,b.id);
  await assert.rejects(readable(db,a.id),status(410));
  await assert.rejects(change(f.id,'rollback',{releaseId:a.id}),status(409));
  await assert.rejects(change(f.id,'withdraw',{releaseId:b.id,fallbackId:a.id}),status(409));
  assert.equal((await readable(db,b.id)).id,b.id);
  assert.equal((await change(f.id,'withdraw',{releaseId:b.id,fallbackId:c.id})).activeReleaseId,c.id);
  await assert.rejects(readable(db,b.id),status(410));
  assert.equal((await change(f.id,'withdraw',{releaseId:c.id})).activeReleaseId,null);
  await assert.rejects(readable(db,c.id),status(410));
  const purges=await db.query("SELECT dedup FROM job WHERE kind='purge' AND dedup=ANY($1::text[])",[[a.id,b.id,c.id]]);
  assert.equal(purges.rows.length,3);
});
test('活动指针回到原值后，旧发布任务与旧回滚请求仍无法覆盖当前版本', async () => {
  const f=await newFlow('stale-epoch');
  const a=await publish(db,(await approval(f.id,'A')).id);
  const initial=await pointer(f.id);
  const late=await approval(f.id,'延迟审核版本');
  const b=await publish(db,(await approval(f.id,'B')).id);
  await change(f.id,'rollback',{releaseId:a.id});
  await assert.rejects(publish(db,late.id),status(409));
  await assert.rejects(changeRelease(db,'admin',f.id,'rollback',{
    releaseId:b.id, reason:'过期请求',expectedActiveId:initial.active_release_id,epoch:initial.epoch
  },'org'),status(409));
  const current=await pointer(f.id);
  assert.equal(current.active_release_id,a.id); assert.ok(current.epoch>initial.epoch);
});


test('事务内复核编辑、审核人与管理员授权，停用后的写入及消息均被阻止', async () => {
  const flow=await newFlow('revoked-roles');
  const draft=await newDraft(flow.id,'授权时序');
  const send=jobHandler(db);
  const before=async ()=>Number((await db.query('SELECT count(*) AS n FROM job')).rows[0].n);
  const prior=await before();
  await db.query("UPDATE auth_members SET active=false WHERE tenant_key='org' AND open_id='editor'");
  try {
    await assert.rejects(submit(db,draft.id,'editor',{revision:draft.revision,reviewers},'org'),status(403));
    assert.equal(await before(),prior);
  } finally { await db.query("UPDATE auth_members SET active=true WHERE tenant_key='org' AND open_id='editor'"); }
  const r=await submit(db,draft.id,'editor',{revision:draft.revision,reviewers},'org');
  const job=(await db.query("SELECT * FROM job WHERE kind='notify' AND dedup=$1",[r.id+'/'+reviewers[0]])).rows[0];
  await db.query("UPDATE auth_members SET roles=ARRAY['member'] WHERE tenant_key='org' AND open_id=$1",[reviewers[0]]);
  const notified=await before();
  try {
    await assert.rejects(decide(db,r.id,reviewers[0],{revision:r.revision,decision:'approved'},'org'),status(403));
    assert.deepEqual(await send(job),{delivered:false,reason:'review_or_recipient_inactive'});
    assert.equal((await db.query('SELECT state FROM review WHERE id=$1',[r.id])).rows[0].state,'pending');
    assert.equal(await before(),notified);
  } finally { await db.query("UPDATE auth_members SET roles=ARRAY['reviewer'] WHERE tenant_key='org' AND open_id=$1",[reviewers[0]]); }
  await decide(db,r.id,reviewers[1],{revision:r.revision,decision:'approved'},'org');
  // A notification still waiting in the outbox after another reviewer's decision is obsolete.
  assert.deepEqual(await send(job),{delivered:false,reason:'review_or_recipient_inactive'});
  const rel=await publish(db,r.id);
  await db.query("UPDATE auth_members SET active=false WHERE tenant_key='org' AND open_id='admin'");
  try {
    await assert.rejects(configureFlow(db,'admin',{service:sample.service},'org',flow.id),status(403));
    await assert.rejects(change(flow.id,'withdraw',{releaseId:rel.id}),status(403));
    assert.equal((await readable(db,rel.id)).id,rel.id);
  } finally { await db.query("UPDATE auth_members SET active=true WHERE tenant_key='org' AND open_id='admin'"); }
});
test('退回意见定位冻结步骤，重试要求意见一致',async ()=>{
  const flow=await newFlow('step-comments');
  const d=await newDraft(flow.id,'审核意见');
  const r=await submit(db,d.id,'editor',{revision:d.revision,reviewers},'org');
  const decision={revision:d.revision,decision:'returned',reason:'核对来源',comments:[{stepId:sample.entry,text:'请补充来源定位'}]};
  await assert.rejects(decide(db,r.id,reviewers[0],{...decision,comments:[{stepId:'absent',text:'检查'}]},'org'),status(422));
  const result=await decide(db,r.id,reviewers[0],decision,'org');
  assert.deepEqual(result.comments,decision.comments);
  assert.deepEqual((await decide(db,r.id,reviewers[0],decision,'org')).comments,result.comments);
  await assert.rejects(decide(db,r.id,reviewers[0],{...decision,comments:[]},'org'),status(409));
});
test('撤回历史版本保留活动代次，基于当前版的审核可继续发布',async ()=>{
  const flow=await newFlow('history-only');
  const a=await publish(db,(await approval(flow.id,'A')).id);
  const b=await publish(db,(await approval(flow.id,'B')).id);
  const next=await approval(flow.id,'C');
  const before=await pointer(flow.id);
  await change(flow.id,'withdraw',{releaseId:a.id});
  assert.deepEqual(await pointer(flow.id),before);
  const c=await publish(db,next.id);
  assert.equal((await readable(db,c.id)).previous_id,b.id);
});
