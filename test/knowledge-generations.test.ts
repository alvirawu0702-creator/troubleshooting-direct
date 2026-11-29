import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test,{type TestContext} from 'node:test';
import {initializeAdminGenerations} from '../src/admin-generations.ts';
import {articleVersions,editArticleDraft,initializeLibrary,listArticles,openPublishedEdit,readArticleDraft} from '../src/admin-library.ts';
import {hasRebuildSource,rebuildArticleVersion} from '../src/admin-rebuild.ts';
import {openAdminSettings} from '../src/admin-settings.ts';
import {migrate,type Db} from '../src/db.ts';
import {one,publishDirectly,readable} from '../src/flows.ts';
import {listSeriesFlows} from '../src/field-guide-series.ts';
import {initializeKnowledge,listKnowledge,readKnowledge} from '../src/admin-knowledge.ts';
import {deleteKnowledge,knowledgeDeleteImpact} from '../src/knowledge-deletion.ts';
import {getImport,listImports,readOriginal,runIntakeJob} from '../src/intake.ts';
import {enqueue} from '../src/jobs.ts';
import {testDb} from './test-db.ts';
import {getAdminWorkflow,saveAdminWorkflow} from '../src/admin-workflow.ts';
import {readWorkflowDefinition,type WorkflowGraph} from '../src/workflow-definition.ts';
import {evaluateWorkflow} from '../src/workflow-evaluation.ts';

const admin={id:'writer',tenant:'workbench'},other={id:'colleague',tenant:'workbench'};
async function revision(tx:Db,number:number) {
  const source='snapshot-'+number,title='规则记录 '+number;
  await tx.query(`INSERT INTO knowledge_imports(id,created_by,request_key,kind,title,source_key,source_hash,filename,state,blocks)
    VALUES ($1,'writer',$1,'html',$2,'test','test','test.html','ready',$3)`,[source,title,
    JSON.stringify([{id:'b1',kind:'paragraph',text:'请查看模拟观察记录 '+number+'。'}])]);
  await tx.query(`INSERT INTO kb_revision(knowledge_id,revision,source_id,original_import_id,title,category,body_html,content_hash,language,source_kind,created_by)
    VALUES('knowledge',$1,$2,'snapshot-1',$3,'Error Code','<p>观察记录</p>','sha-fixture','zh','html','writer')`,[number,source,title]);
  await tx.query('UPDATE kb_article SET revision=$1,title=$2 WHERE id=$3',[number,title,'knowledge']);
}
async function fixture(t:TestContext) {
  const db=await testDb(),dir=await mkdtemp(join(tmpdir(),'kb-generation-'));
  t.after(async()=>{await db.close();await rm(dir,{recursive:true,force:true});});
  await migrate(db);await initializeLibrary(db);
  await db.tx(async tx=>{
    await tx.query("INSERT INTO auth_members VALUES ('workbench','writer',ARRAY['admin'],true),('workbench','colleague',ARRAY['editor'],true)");
    await tx.query("INSERT INTO kb_article(id,revision,title,category,created_by) VALUES('knowledge',1,'规则记录','Error Code','writer')");
    await revision(tx,1);
  });
  return {db,settings:openAdminSettings(dir)};
}
const knowledge={knowledgeId:'knowledge',knowledgeRevision:1,method:'local'};

test('已发布流程自行命名后，工作台与系列目录沿用编辑标题，其他版本仍可继承知识标题',async t=>{
  const {db,settings}=await fixture(t);
  const runs=await initializeAdminGenerations(db,settings);
  const original=await runs.submit({...knowledge,requestKey:'published-title'},admin,false);
  const graph={...original.graph,seriesCodes:['K135'],entry:'check',steps:[{
    id:'check',kind:'stop',actor:'owner',scope:'general',title:'检查',body:'查看显示内容。',actions:[]
  }]};
  const initial=await editArticleDraft(db,original.id,{graph,revision:original.revision},admin);
  const first=await publishDirectly(db,original.id,admin.id,admin.tenant,initial.revision);
  const working=await openPublishedEdit(db,original.id,admin);
  await db.tx(tx=>revision(tx,2));
  const draft=await readArticleDraft(db,working.id,admin.tenant);
  assert.equal(draft.graph.title,'规则记录 2');
  const title='手工命名的排障流';
  const edited=await editArticleDraft(db,working.id,{revision:draft.revision,graph:{...draft.graph,title}},admin);
  assert.equal((await readArticleDraft(db,working.id)).graph.title,title);
  assert.equal((await listSeriesFlows(db,'K135','zh')).flows[0].title,'规则记录 2');
  const second=await publishDirectly(db,working.id,admin.id,admin.tenant,edited.revision);
  await db.tx(tx=>revision(tx,3));
  assert.equal((await readable(db,first.releaseId)).summary.title,'规则记录 3');
  assert.equal((await readable(db,second.releaseId)).summary.title,title);
  assert.equal((await listSeriesFlows(db,'K135','zh')).flows[0].title,title);
  assert.deepEqual((await articleVersions(db,original.flow_id)).map(v=>v.title),[title,'规则记录 3']);
  const next=await openPublishedEdit(db,working.id,admin);
  const copy=await readArticleDraft(db,next.id);
  assert.equal(copy.graph.title,title);
  assert.equal(copy.graph.customTitle,true);
});

test('真正的全文生成按知识条件选择指令，将提交时的编排版本与实际路径绑定到草稿',async t=>{
  const {db,settings}=await fixture(t);
  const config=settings.saveGlm({apiKey:'fixture-workflow'});
  const original=await readWorkflowDefinition(db);
  const graph:WorkflowGraph={
    nodes:[...original.graph.nodes,
      {id:'lang',type:'condition',label:'中文知识',config:{test:'isChinese'},x:100,y:0},
      {id:'chinese',type:'instruction',label:'中文提示',config:{text:'测试指令一'},x:200,y:10},
      {id:'other',type:'instruction',label:'其他语言提示',config:{text:'另一条分支'},x:200,y:100},
      {id:'shared',type:'instruction',label:'统一格式',config:{text:'测试指令二'},x:300,y:40}],
    edges:[...original.graph.edges.filter(e=>e.from!=='start'),{from:'start',to:'lang',port:'next'},
      {from:'lang',to:'chinese',port:'true'},{from:'lang',to:'other',port:'false'},
      {from:'chinese',to:'shared',port:'next'},{from:'other',to:'shared',port:'next'},
      {from:'shared',to:'generate',port:'next'}]};
  const english=[{id:'b1',kind:'paragraph' as const,text:'Check the scanner and read the display.'}];
  const mixed=[...english,{id:'b2',kind:'link' as const,text:'Watch on YouTube',url:'https://www.youtube.com/watch?v=example'},
    {id:'b3',kind:'image' as const,text:'培训图片'}];
  for(const [condition,blocks,result] of [['isEnglish',mixed,true],['isChinese',mixed,false],
    ['hasVideo',mixed,true],['hasVideo',english,false],['hasImage',mixed,true],['hasImage',english,false]] as const){
    const check=structuredClone(graph);
    const gate=check.nodes.find(n=>n.type==='condition')!;
    gate.config.test=condition;
    assert.equal(evaluateWorkflow(check,blocks).path.find(n=>n.id==='lang')?.port,String(result));
  }
  const active=await saveAdminWorkflow(db,config.model,admin,{revision:original.revision,graph});
  let calls=0,reached!:()=>void,release!:()=>void;
  const submitted=new Promise<void>(r=>reached=r),hold=new Promise<void>(r=>release=r);
  const quote='请查看模拟观察记录 1。';
  const draft={title:'记录',description:'模拟',applicability:'测试',entry:'s',gaps:[],steps:[
    {id:'s',kind:'stop',title:'查看记录',body:quote,actor:'owner',scope:'general',evidence:{blockId:'b1',quote},actions:[]}]};
  const ctx=settings.glmExecution(async(_url,options)=>{
    calls++;
    const messages=JSON.parse(String(options?.body)).messages;
    assert.deepEqual(JSON.parse(messages[1].content).map((block:any)=>block.text),[quote]);
    assert.match(messages[0].content,/sourcePlan/);
    if(calls===1){
      assert.match(messages[0].content,/测试指令一[\s\S]+测试指令二/);
      assert.doesNotMatch(messages[0].content,/另一条分支/);
    } else assert.doesNotMatch(messages[0].content,/测试指令|另一条分支/);
    reached();await hold;
    return Response.json({choices:[{message:{content:JSON.stringify(draft)}}]});
  });
  const runs=await initializeAdminGenerations(db,{...settings,glmExecution:()=>ctx});
  const job={...knowledge,method:'ai',configId:config.settingsVersion,requestKey:'workflow-run'};
  await runs.submit(job,admin,true);
  await Promise.race([submitted,runs.drain().then(()=>{throw Error('生成任务在调用模型前结束');})]);
  const reset=await saveAdminWorkflow(db,config.model,admin,{revision:active.revision,graph:original.graph});
  assert.equal((await runs.submit(job,admin,true)).workflowRevision,active.revision);
  await assert.rejects(runs.submit({...job,requestKey:'new-plan-during-generation'},admin,true),{status:409});
  // Rename while GLM is answering for the original source revision.
  await db.tx(tx=>revision(tx,2));
  release();await runs.drain();
  const finished=await runs.status(job.requestKey,admin);
  assert.equal(finished.state,'succeeded',finished.error);
  const generated=await one(db,'SELECT source_id,graph FROM draft WHERE id=$1',[finished.draftId]);
  assert.equal(generated.source_id,'snapshot-1');
  assert.equal(generated.graph.title,'规则记录 2');
  const last=(await getAdminWorkflow(db,config.model)).lastRun;
  assert.equal(last.workflowRevision,active.revision);
  assert.deepEqual(last.workflowPath.map((n:{id:string})=>n.id),['start','lang','chinese','shared','generate','validate','output']);
  assert.equal(last.workflowPath[1].port,'true');
  const second=await runs.submit({...job,flowId:finished.flowId,requestKey:'next-draft'},admin,false);
  assert.notEqual(second.id,finished.draftId);
  assert.equal(second.graph.title,'规则记录 2');
  assert.equal((await getAdminWorkflow(db,config.model)).lastRun.workflowRevision,reset.revision);
  assert.equal(calls,2);
});

test('确认知识删除范围后清除关联排障流、历史发布和任务，保留共享知识及无关流程',async t=>{
  const {db,settings}=await fixture(t),runs=await initializeAdminGenerations(db,settings);
  const draft=await runs.submit({...knowledge,requestKey:'linked'},admin,false);
  await assert.rejects(knowledgeDeleteImpact(db,other,'knowledge'),{status:403});
  const first=await knowledgeDeleteImpact(db,admin,'knowledge');
  assert.deepEqual(first.flows,[{id:draft.flow_id,title:draft.graph.title,published:false,shared:false}]);
  await db.tx(async tx=>{
    await tx.query("INSERT INTO kb_article(id,revision,title,created_by) VALUES('keeper',1,'保留知识','writer')");
    await tx.query(`INSERT INTO knowledge_imports(id,created_by,request_key,kind,title,source_key,source_hash,filename,state,blocks)
      SELECT 'keep-source',created_by,'keep-source',kind,title,source_key,source_hash,filename,state,blocks FROM knowledge_imports WHERE id='snapshot-1'`);
    await tx.query(`INSERT INTO kb_revision(knowledge_id,revision,source_id,original_import_id,title,body_html,content_hash,language,source_kind,created_by)
      VALUES('keeper',1,'keep-source','keep-source','保留知识','<p>保留</p>','hash','zh','html','writer')`);
    await tx.query("INSERT INTO kb_flow_link(knowledge_id,flow_id) VALUES('keeper',$1)",[draft.flow_id]);
    await tx.query("INSERT INTO flow(id,slug,service_links) VALUES ('keep-flow','keep-flow','{}'),('legacy-flow','legacy-flow','{}')");
    await tx.query(`INSERT INTO draft(id,flow_id,source_id,owner_id,graph) VALUES('legacy-draft','legacy-flow','snapshot-1','writer','{"title":"旧草稿"}')`);
    await tx.query(`INSERT INTO review(id,draft_id,flow_id,revision,source_id,graph,reviewers,submitter,expected_epoch,state)
      VALUES('published-review',$1,$2,1,'snapshot-1','{}','[]','writer',0,'published')`,[draft.id,draft.flow_id]);
    await tx.query(`INSERT INTO flow_release(id,flow_id,review_id,summary,graph,summary_hash,graph_hash)
      VALUES('old-release',$1,'published-review','{}','{}','hash1','hash2')`,[draft.flow_id]);
    await tx.query("UPDATE flow SET active_release_id='old-release',epoch=1 WHERE id=$1",[draft.flow_id]);
    await enqueue(tx,'notify','old-review-notice',{reviewId:'published-review'});
    await enqueue(tx,'publish','published-review',{reviewId:'published-review'});
  });
  await assert.rejects(deleteKnowledge(db,admin,'knowledge',first.token),{status:409});
  const confirmed=await knowledgeDeleteImpact(db,admin,'knowledge');
  assert.equal(confirmed.flows.length,2);
  assert.deepEqual(confirmed.flows.find(f=>f.id===draft.flow_id),{id:draft.flow_id,title:draft.graph.title,published:true,shared:true});
  await db.query('UPDATE flow SET disabled=true WHERE id=$1',[draft.flow_id]);
  assert.equal((await knowledgeDeleteImpact(db,admin,'knowledge')).flows.find(f=>f.id===draft.flow_id)?.published,false);
  await db.query('UPDATE flow SET disabled=false WHERE id=$1',[draft.flow_id]);
  await assert.rejects(deleteKnowledge(db,other,'knowledge',confirmed.token),{status:403});
  for(let i=0;i<2;i++) assert.deepEqual(await deleteKnowledge(db,admin,'knowledge',confirmed.token),{id:'knowledge',deleted:true});
  await initializeKnowledge(db);
  assert.deepEqual((await listKnowledge(db,new URLSearchParams())).items.map(x=>x.id),['keeper']);
  assert.deepEqual((await readKnowledge(db,'keeper')).flowIds,[]);
  await assert.rejects(readKnowledge(db,'knowledge'),{status:404});
  assert.deepEqual((await db.query('SELECT id FROM flow')).rows,[{id:'keep-flow'}]);
  assert.equal((await db.query('SELECT id FROM review UNION SELECT id FROM flow_release UNION SELECT id FROM draft')).rows.length,0);
  assert.equal((await db.query("SELECT id FROM job WHERE kind IN ('publish','notify')")).rows.length,0);
  assert.equal((await db.query("SELECT id FROM job WHERE kind='purge' AND dedup='delete/old-release' AND payload->>'releaseId'='old-release'")).rows.length,1);
  assert.deepEqual((await one(db,"SELECT info FROM audit WHERE action='delete-flow' AND resource=$1",[draft.flow_id])).info.releaseIds,['old-release']);
  await assert.rejects(runs.status('linked',admin),{status:404});
  await assert.rejects(runs.submit({...knowledge,requestKey:'retry-deleted'},admin,false),{status:404});
  await assert.rejects(getImport(db,'snapshot-1'),{status:404});
  await assert.rejects(readOriginal(db,'snapshot-1'),{status:404});
  await assert.rejects(runIntakeJob(db,'import',{id:'snapshot-1'}),{status:404});
  assert.deepEqual((await listImports(db)).map(x=>x.id),['keep-source']);
  const noFlows=await knowledgeDeleteImpact(db,admin,'keeper');
  assert.deepEqual(noFlows.flows,[]);
  await deleteKnowledge(db,admin,'keeper',noFlows.token);
  assert.equal((await listKnowledge(db,new URLSearchParams())).totalCount,0);
});

test('删除知识时保留其他知识共用的 Word 原件，已发出的生成响应不能创建排障流',async t=>{
  const {db,settings}=await fixture(t);
  await db.tx(async tx=>{
    await tx.query(`INSERT INTO knowledge_imports(id,created_by,request_key,kind,title,source_key,source_hash,filename,state,blocks)
      SELECT 'shared-word',created_by,'word-key','docx',title,source_key,source_hash,'shared.docx',state,blocks FROM knowledge_imports WHERE id='snapshot-1'`);
    await tx.query(`INSERT INTO knowledge_imports(id,created_by,request_key,kind,title,source_key,source_hash,filename,state,blocks)
      SELECT 'keeper-snapshot',created_by,'keeper-key',kind,title,source_key,source_hash,filename,state,blocks FROM knowledge_imports WHERE id='snapshot-1'`);
    await tx.query("INSERT INTO kb_staged_import VALUES('shared-word')");
    await tx.query("UPDATE kb_revision SET original_import_id='shared-word' WHERE knowledge_id='knowledge'");
    await tx.query("INSERT INTO kb_article(id,revision,title,created_by) VALUES('keeper',1,'知识 B','writer')");
    await tx.query(`INSERT INTO kb_revision(knowledge_id,revision,source_id,original_import_id,title,body_html,content_hash,language,source_kind,created_by)
      VALUES('keeper',1,'keeper-snapshot','shared-word','知识 B','<p>保留</p>','hash','zh','docx','writer')`);
  });
  let begin!:()=>void,complete!:()=>void;
  const started=new Promise<void>(resolve=>begin=resolve),hold=new Promise<void>(resolve=>complete=resolve);
  const cfg=settings.saveGlm({apiKey:'disposable-test-value'});
  const model=settings.glmExecution(async()=>{
    begin();await hold;
    return Response.json({choices:[{finish_reason:'stop',message:{content:'{"steps":[],"gaps":[]}'}}]});
  });
  const runs=await initializeAdminGenerations(db,{...settings,glmExecution:()=>model});
  await runs.submit({...knowledge,requestKey:'slow-delete',method:'ai',configId:cfg.settingsVersion},admin,true);
  await started;
  try{
    const confirmed=await knowledgeDeleteImpact(db,admin,'knowledge');
    await deleteKnowledge(db,admin,'knowledge',confirmed.token);
  }finally{complete();await runs.drain();}
  assert.deepEqual((await db.query('SELECT id FROM draft UNION SELECT id FROM flow')).rows,[]);
  await assert.rejects(runs.status('slow-delete',admin),{status:404});
  await assert.rejects(getImport(db,'snapshot-1'),{status:404});
  assert.equal((await getImport(db,'shared-word')).state,'ready');
  assert.equal((await readKnowledge(db,'keeper')).importId,'shared-word');
  await initializeKnowledge(db);
  assert.deepEqual((await listKnowledge(db,new URLSearchParams())).items.map(x=>x.id),['keeper']);
});

test('首建并发复用一次生成，跨账号别名独立，后续版本固定修订，禁用后旧生成入口也受限',async t=>{
  const {db,settings}=await fixture(t), runs=await initializeAdminGenerations(db,settings);
  const first=await Promise.all([
    runs.submit({...knowledge,requestKey:'a'},admin,true),
    runs.submit({...knowledge,requestKey:'b'},other,true)
  ]);
  await runs.drain();
  const a=await runs.status(first[0].requestKey,admin), b=await runs.status(first[1].requestKey,other);
  for(const state of [...first,a,b])
    assert.deepEqual([state.method,state.knowledgeId,state.knowledgeRevision],['local','knowledge',1]);
  assert.ok(a.draftId && a.flowId);assert.equal(a.draftId,b.draftId);
  assert.equal((await one(db,'SELECT count(*)::int AS n FROM flow',[])).n,1);
  assert.equal((await one(db,'SELECT count(*)::int AS n FROM draft',[])).n,1);
  await assert.rejects(runs.status('b',admin),{status:404});
  await assert.rejects(runs.submit({...knowledge,requestKey:'b',knowledgeRevision:2},other,true),{status:409});
  const reselect=await runs.submit({...knowledge,requestKey:'c'},other,false);
  assert.equal(reselect.id,a.draftId);
  await db.tx(tx=>revision(tx,2));
  const second=await runs.submit({...knowledge,knowledgeRevision:2,requestKey:'new-version',flowId:a.flowId},admin,false);
  assert.notEqual(second.id,a.draftId);assert.equal(second.flow_id,a.flowId);assert.equal(second.source_id,'snapshot-2');
  assert.equal(second.graph.title,'规则记录 2');
  const prev=await readArticleDraft(db,a.draftId);
  assert.equal(prev.knowledgeId,'knowledge');assert.equal(prev.knowledgeRevision,1);assert.equal(prev.latestKnowledgeRevision,2);
  assert.equal(prev.titleKnowledgeId,'knowledge');assert.equal(prev.graph.title,'规则记录 2');
  assert.deepEqual((await articleVersions(db,a.flowId)).map(row=>row.title),['规则记录 2','规则记录 2']);
  assert.equal((await listArticles(db,new URLSearchParams({q:'规则记录 2'}))).total,1);
  const edited=await editArticleDraft(db,a.draftId,{revision:prev.revision,graph:{...prev.graph,title:'规则记录 1',description:'已修改说明'}},other);
  assert.equal(edited.graph.title,'规则记录 2');assert.equal(edited.graph.description,'已修改说明');
  assert.equal((await knowledgeDeleteImpact(db,admin,'knowledge')).flows[0].title,'规则记录 2');
  const library=await listArticles(db,new URLSearchParams({knowledgeId:'knowledge'}));
  assert.equal(library.items[0].versions,2);assert.equal(library.items[0].knowledgeRevision,2);
  await db.query("UPDATE kb_article SET status='disabled' WHERE id='knowledge'");
  assert.equal((await readArticleDraft(db,second.id)).knowledgeStatus,'disabled');
  await assert.rejects(runs.submit({...knowledge,requestKey:'forbidden-first'},admin,true),{status:409});
  await assert.rejects(runs.submit({...knowledge,requestKey:'forbidden-next',flowId:a.flowId},other,false),{status:409});
  await assert.rejects(runs.submit({sourceId:'snapshot-1',method:'local',requestKey:'legacy',flowId:a.flowId},admin,false),{status:409});

  await db.query(`INSERT INTO knowledge_generations(id,import_id,created_by,request_key,full_document_config,state,suggestion)
    VALUES('archived','snapshot-1','writer','history','fixture','ready',$1)`,[JSON.stringify(prev.graph)]);
  await db.query("UPDATE local_admin_generations SET model_generation_id='archived' WHERE draft_id=$1",[a.draftId]);
  assert.equal(await hasRebuildSource(db,a.draftId,admin.tenant),false);
  await assert.rejects(rebuildArticleVersion(db,a.draftId,'blocked-rebuild',admin),{status:409});
  assert.equal((await one(db,'SELECT count(*)::int AS n FROM draft',[])).n,2);
  await db.query("UPDATE kb_article SET status='enabled' WHERE id='knowledge'");
  assert.equal(await hasRebuildSource(db,a.draftId,admin.tenant),true);
});

test('历史知识关联多条流程，列表读取全部，创建入口要求选择既有目标',async t=>{
  const {db,settings}=await fixture(t);
  const runs=await initializeAdminGenerations(db,settings);
  const primary=await runs.submit({...knowledge,requestKey:'first'},admin,false);
  await db.query(`INSERT INTO knowledge_imports(id,created_by,request_key,kind,title,source_key,source_hash,filename,state,blocks)
    SELECT 'old-unmapped',created_by,'old-unmapped',kind,title,source_key,source_hash,filename,state,blocks FROM knowledge_imports WHERE id='snapshot-1'`);
  const otherFlow=await runs.submit({sourceId:'old-unmapped',method:'local',requestKey:'other-unmapped'},admin,false);
  const manual=await editArticleDraft(db,otherFlow.id,{revision:otherFlow.revision,graph:{...otherFlow.graph,title:'独立命名'}},admin);
  assert.equal(manual.graph.title,'独立命名');
  await assert.rejects(runs.submit({...knowledge,requestKey:'not-linked',flowId:otherFlow.flow_id},admin,true),{status:409});
  await db.query("INSERT INTO kb_flow_link(knowledge_id,flow_id) VALUES('knowledge',$1)",[otherFlow.flow_id]);
  const library=await listArticles(db,new URLSearchParams({knowledgeId:'knowledge'}));
  assert.deepEqual(new Set(library.items.map(x=>x.id)),new Set([primary.flow_id,otherFlow.flow_id]));
  await assert.rejects(runs.submit({...knowledge,requestKey:'ambiguous'},admin,false),{status:409});
  const next=await runs.submit({...knowledge,requestKey:'selected',flowId:otherFlow.flow_id},admin,false);
  assert.equal(next.flow_id,otherFlow.flow_id);assert.equal(next.source_id,'snapshot-1');
  const old=await readArticleDraft(db,otherFlow.id);
  assert.equal(old.knowledgeId,null);assert.equal(old.source_id,'old-unmapped');
  assert.equal(old.titleKnowledgeId,'knowledge');assert.equal(old.graph.title,'规则记录 1');
});

test('全文任务等待模型期间禁用知识，待执行和完成时均不能创建草稿',async t=>{
  const {db,settings}=await fixture(t);
  const cfg=settings.saveGlm({apiKey:'disposable-test-value'});
  let begin!:()=>void,finish!:()=>void;
  const started=new Promise<void>(resolve=>begin=resolve), pending=new Promise<void>(resolve=>finish=resolve);
  const ctx=settings.glmExecution(async()=>{begin();await pending;return Response.json({choices:[{finish_reason:'stop',message:{content:'{"steps":[],"gaps":[]}'}}]});});
  const runs=await initializeAdminGenerations(db,{...settings,glmExecution:()=>ctx});
  await runs.submit({...knowledge,requestKey:'slow',method:'ai',configId:cfg.settingsVersion},admin,true);
  await started;
  const duplicate=await runs.submit({...knowledge,requestKey:'join'},other,true);
  assert.equal(duplicate.state,'running');
  await db.query("UPDATE kb_article SET status='disabled' WHERE id='knowledge'");
  finish();await runs.drain();
  const failed=await runs.status('join',other);
  assert.equal(failed.state,'failed');assert.match(failed.error!,/禁用/);
  assert.deepEqual([failed.method,failed.knowledgeId,failed.knowledgeRevision],['ai','knowledge',1]);
  assert.equal((await one(db,'SELECT count(*)::int AS n FROM draft',[])).n,0);
  assert.equal((await one(db,'SELECT count(*)::int AS n FROM kb_flow_link',[])).n,0);
});

test('通过通用接口创建的历史草稿按可证知识来源可见，可在原流程创建新版',async t=>{
  const {db,settings}=await fixture(t),runs=await initializeAdminGenerations(db,settings);
  await db.query("INSERT INTO flow(id,slug,service_links) VALUES('legacy-flow','legacy','{}')");
  await db.query(`INSERT INTO draft(id,flow_id,source_id,owner_id,graph)
    VALUES('legacy-draft','legacy-flow','snapshot-1','writer','{"title":"历史导入","steps":[]}')`);
  await db.query("INSERT INTO kb_flow_link VALUES('knowledge','legacy-flow')");
  const historic=await articleVersions(db,'legacy-flow');
  assert.equal(historic[0].method,'legacy');assert.equal(historic[0].draftId,'legacy-draft');
  const old=await readArticleDraft(db,'legacy-draft');
  const saved=await editArticleDraft(db,'legacy-draft',{revision:1,graph:{...old.graph,title:'修订历史资料'}},admin);
  assert.equal(saved.revision,2);
  const next=await runs.submit({...knowledge,requestKey:'legacy-next',flowId:'legacy-flow'},admin,false);
  assert.equal(next.flow_id,'legacy-flow');
  assert.equal((await articleVersions(db,'legacy-flow')).length,2);
  assert.equal((await one(db,'SELECT count(*)::int n FROM local_admin_generations',[])).n,1);
});
