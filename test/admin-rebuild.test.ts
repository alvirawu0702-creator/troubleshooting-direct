import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {initializeAdminGenerations} from '../src/admin-generations.ts';
import {articleVersions,initializeLibrary,readArticleDraft} from '../src/admin-library.ts';
import {readSystemServiceLinks,saveSystemServiceLinks} from '../src/admin-service-links.ts';
import {defaultServiceLinks} from '../src/service-defaults.ts';
import {hasRebuildSource,presentDraftInstructions,rebuildArticleVersion} from '../src/admin-rebuild.ts';
import {openAdminSettings} from '../src/admin-settings.ts';
import {migrate} from '../src/db.ts';
import {createDraft,decide,one,publish,readable,submit} from '../src/flows.ts';
import {testDb,testService} from './test-db.ts';

test('按新版规则另存使用选中版本的生成底稿，同一次操作可重试并保留人工修改',async t=>{
  const db=await testDb();
  const directory=await mkdtemp(join(tmpdir(),'rebuild-draft-'));
  t.after(async()=>{await db.close();await rm(directory,{recursive:true,force:true});});
  await migrate(db);
  await initializeLibrary(db);
  await initializeAdminGenerations(db,openAdminSettings(directory));
  const editor={id:'a',tenant:'team'};
  await db.query(`INSERT INTO auth_members VALUES
    ('team','a',ARRAY['editor'],true),('team','b',ARRAY['editor'],true),('other','x',ARRAY['editor'],true)`);
  const quote='停止使用并联系售后。';
  const blocks=[{id:'b1',kind:'paragraph',text:quote}];
  const graph={title:'模型生成的流程',description:'模拟',applicability:'测试',entry:'s1',gaps:[],steps:[{
    id:'s1',kind:'stop',actor:'owner',scope:'general',title:'停止',body:quote,evidence:{blockId:'b1',quote},actions:[]}]};
  const service=testService;
  await db.query('INSERT INTO flow(id,slug,service_links) VALUES($1,$1,$2)',['flow1',JSON.stringify(service)]);
  await db.query(`INSERT INTO knowledge_imports(id,created_by,request_key,kind,title,source_key,source_hash,filename,state,blocks)
    VALUES ('src','a','imp','text','测试原文','object','hash','f.txt','ready',$1)`,[JSON.stringify(blocks)]);
  await db.query(`INSERT INTO knowledge_generations(id,import_id,full_document_config,created_by,request_key,state,suggestion)
    VALUES ('k1','src','original-config','a','model','ready',$1)`,[JSON.stringify(graph)]);
  const original=await createDraft(db,'a','flow1',{graph:{...graph,title:'人工编辑的版本'},sourceId:'src'},'team');
  await db.query(`INSERT INTO local_admin_generations(request_key,request_hash,source_id,method,model_generation_id,actor_id,tenant_key,draft_id)
    VALUES ('original','hash','src','ai','k1','a','team',$1)`,[original.id]);
  const newerBlocks=[{id:'b2',kind:'paragraph',text:'结束本次记录。'}];
  const newerGraph={...graph,title:'另一篇原文对应的生成底稿',steps:[{...graph.steps[0],body:newerBlocks[0].text,
    evidence:{blockId:'b2',quote:newerBlocks[0].text}}]};
  await db.query(`INSERT INTO knowledge_imports(id,created_by,request_key,kind,title,source_key,source_hash,filename,state,blocks)
    VALUES ('src2','a','imp2','text','新版原文','object2','hash2','f2.txt','ready',$1)`,[JSON.stringify(newerBlocks)]);
  await db.query(`INSERT INTO knowledge_generations(id,import_id,full_document_config,created_by,request_key,state,suggestion)
    VALUES ('k2','src2','new-config','a','model2','ready',$1)`,[JSON.stringify(newerGraph)]);
  const subsequent=await createDraft(db,'a','flow1',{graph:newerGraph,sourceId:'src2'},'team');
  await db.query(`INSERT INTO local_admin_generations(request_key,request_hash,source_id,method,model_generation_id,actor_id,tenant_key,draft_id)
    VALUES ('newer','hash2','src2','ai','k2','a','team',$1)`,[subsequent.id]);
  assert.equal(await hasRebuildSource(db,original.id,'team'),true);
  const preview=await presentDraftInstructions(db,original,'team');
  assert.equal(preview.title,'人工编辑的版本');
  assert.ok(preview.steps[0].bodyLayout.some((part:any)=>part.type==='paragraph' && part.text===quote));
  assert.equal((await one(db,'SELECT * FROM draft WHERE id=$1',[original.id])).graph.steps[0].bodyLayout,undefined);
  assert.equal(await hasRebuildSource(db,original.id,'other'),false);
  await assert.rejects(rebuildArticleVersion(db,original.id,'forbidden',{id:'nonmember',tenant:'team'}),{status:403});
  await assert.rejects(rebuildArticleVersion(db,original.id,'other',{id:'x',tenant:'other'}),{status:404});
  const [saved,retry]=await Promise.all([1,2].map(()=>rebuildArticleVersion(db,original.id,'once',editor)));
  assert.equal(saved.id,retry.id);
  assert.notEqual(saved.id,original.id);
  assert.equal((await articleVersions(db,'flow1')).length,3);
  const copy=await one(db,'SELECT * FROM draft WHERE id=$1',[saved.id]);
  assert.equal(copy.graph.title,graph.title);
  assert.deepEqual(copy.graph.service,service);
  assert.equal(copy.source_id,original.source_id);
  assert.equal(copy.state,'editing');
  const prior=await one(db,'SELECT * FROM draft WHERE id=$1',[original.id]);
  assert.deepEqual(prior,original);
  await assert.rejects(rebuildArticleVersion(db,saved.id,'once',editor),{status:409});
  await assert.rejects(rebuildArticleVersion(db,original.id,'once',{id:'b',tenant:'team'}),{status:409});
  assert.equal(await hasRebuildSource(db,subsequent.id,'team'),true);
  await db.query("UPDATE local_admin_generations SET model_generation_id='k1' WHERE draft_id=$1",[subsequent.id]);
  assert.equal(await hasRebuildSource(db,subsequent.id,'team'),false);
  await db.query('UPDATE knowledge_generations SET full_document_config=NULL,policy_version=1 WHERE id=$1',['k1']);
  assert.equal(await hasRebuildSource(db,original.id,'team'),false);
  await assert.rejects(rebuildArticleVersion(db,original.id,'excerpt',editor),{status:404});
  assert.equal((await articleVersions(db,'flow1')).length,3);
  await db.query("INSERT INTO auth_members VALUES ('team','r',ARRAY['reviewer'],true)");
  const submitted=await submit(db,original.id,'a',{revision:original.revision,reviewers:['r']},'team',presentDraftInstructions);
  const frozen=await one(db,'SELECT graph FROM review WHERE id=$1',[submitted.id]);
  assert.deepEqual(frozen.graph,preview);
  const reviewed=await one(db,'SELECT * FROM draft WHERE id=$1',[original.id]);
  assert.deepEqual(await presentDraftInstructions(db,reviewed,'team'),frozen.graph);

  // Exercise the first upgrade of a library with an existing review and custom per-flow defaults.
  await db.query("INSERT INTO flow(id,slug,service_links) VALUES ('standalone','standalone',$1)",[JSON.stringify(service)]);
  await db.query('DELETE FROM local_admin_service_settings');
  await initializeLibrary(db);
  assert.deepEqual((await readArticleDraft(db,saved.id)).graph.service,defaultServiceLinks);
  assert.deepEqual((await readArticleDraft(db,original.id)).graph.service,service);
  const admin={id:'admin',tenant:'team'};
  await db.query("INSERT INTO auth_members VALUES ('team','admin',ARRAY['admin'],true)");
  const next={ticket:'https://repairs.company.cn/ticket',store:'https://repairs.company.cn/stores',purchase:''};
  const update={...next,expectedService:defaultServiceLinks};
  await assert.rejects(saveSystemServiceLinks(db,editor,update),{status:403});
  const results=await Promise.allSettled([saveSystemServiceLinks(db,admin,update),saveSystemServiceLinks(db,admin,update)]);
  assert.equal(results.filter(result=>result.status==='fulfilled').length,1);
  assert.ok(results.some(result=>result.status==='rejected' && result.reason.status===409));
  await initializeLibrary(db);
  assert.deepEqual(await readSystemServiceLinks(db),next);
  assert.deepEqual((await one(db,"SELECT service_links FROM flow WHERE id='standalone'",[])).service_links,service);
  await decide(db,submitted.id,'r',{revision:submitted.revision,decision:'approved'},'team');
  const release=await publish(db,submitted.id);
  const published=await readable(db,release.id);
  assert.deepEqual(published.graph.service,service);
  assert.deepEqual(published.summary.service,service);
  const submittedCopy=await submit(db,saved.id,'a',{revision:copy.revision,reviewers:['r']},'team',presentDraftInstructions);
  assert.deepEqual((await one(db,'SELECT graph FROM review WHERE id=$1',[submittedCopy.id])).graph.service,next);
});
