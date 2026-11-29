import assert from 'node:assert/strict';
import test from 'node:test';
import {mkdtemp,readFile,readdir,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {testDb} from './test-db.ts';
import {initializeKnowledge,saveKnowledge} from '../src/admin-knowledge.ts';

test('旧发布自动使用主来源的现名，重命名同步全部关联流程且保留冻结版本',async t=>{
  const db=await testDb(),dir=await mkdtemp(join(tmpdir(),'kb-flow-names-')),previous=process.env.OBJECT_DIR;
  process.env.OBJECT_DIR=dir;
  t.after(async()=>{if(previous)process.env.OBJECT_DIR=previous;else delete process.env.OBJECT_DIR;await db.close();await rm(dir,{recursive:true,force:true});});
  const sqlDir=new URL('../sql/',import.meta.url),migration='zz-knowledge-flow-name.sql';
  for(const file of (await readdir(sqlDir)).filter(f=>f.endsWith('.sql')&&f!==migration).sort()){
    await db.query(await readFile(new URL(file,sqlDir),'utf8'));
  }
  await db.query("INSERT INTO auth_members VALUES('org','ed',ARRAY['editor'],true)");
  const actor={tenant:'org',id:'ed'},form={category:'Error Code',body:'<p>Check the display.</p>'};
  const second=await saveKnowledge(db,actor,undefined,{...form,title:'Secondary article'});
  const first=await saveKnowledge(db,actor,undefined,{...form,title:'Original article'});
  const revise=(article:any,title:string,body=article.body)=>saveKnowledge(db,actor,article.id,{...form,body,title,revision:article.revision});
  await db.query(`INSERT INTO flow(id,slug,service_links) VALUES
    ('A','alpha','{}'),('B','beta','{}'),('legacy','legacy','{}'),('raw','raw','{}')`);
  await db.query(`INSERT INTO draft(id,flow_id,source_id,owner_id,graph) VALUES
    ('old','A',$1,'ed','{"title":"Generated name"}'),('later','A',$2,'ed','{}')`,[first.sourceId,second.sourceId]);
  await db.query(`INSERT INTO audit(actor,action,resource,info,created_at) VALUES
    ('ed','generate-knowledge-flow',$1,'{"draftId":"old","flowId":"A"}','2025-01-01'),
    ('ed','generate-knowledge-flow',$2,'{"draftId":"later","flowId":"A"}','2025-01-02')`,[first.id,second.id]);
  // Only the secondary historical link was registered; the original draft proves the missing link.
  await db.query("INSERT INTO kb_flow_link VALUES($1,'A'),($2,'B')",[second.id,first.id]);
  await db.query(`INSERT INTO knowledge_imports(id,created_by,request_key,kind,title,source_key,source_hash,filename,state,blocks)
    VALUES('old-import','ed','old-import','text','Legacy knowledge','missing','missing','old','ready','[{"id":"b1","kind":"paragraph","text":"Text"}]')`);
  await db.query(`INSERT INTO draft(id,flow_id,source_id,owner_id,graph) VALUES
    ('legacy-draft','legacy','old-import','ed','{"title":"Legacy model name"}'),
    ('raw-draft','raw','unassociated','ed','{"title":"Standalone"}')`);
  await db.query(`INSERT INTO review(id,draft_id,flow_id,revision,source_id,graph,reviewers,submitter,state,expected_epoch)
    SELECT 'review-'||id,id,flow_id,1,source_id,graph,'[]','ed','published',0 FROM draft WHERE id IN ('old','legacy-draft')`);
  await db.query(`INSERT INTO flow_release(id,flow_id,review_id,summary,graph,summary_hash,graph_hash)
    SELECT 'release-'||draft_id,flow_id,id,graph,graph,'original-summary-hash','original-graph-hash' FROM review`);
  await db.query("UPDATE flow f SET active_release_id=r.id,epoch=1 FROM flow_release r WHERE f.id=r.flow_id");
  const snapshots=async()=>(await db.query('SELECT r.*,v.graph AS review_graph,f.active_release_id,f.epoch FROM flow_release r JOIN review v ON r.review_id=v.id JOIN flow f ON f.id=r.flow_id ORDER BY r.id')).rows;
  const frozen=await snapshots();
  const names=async()=>(await db.query('SELECT flow_id,title FROM flow_knowledge_name ORDER BY flow_id')).rows;
  const events=async()=>(await db.query("SELECT resource,actor FROM audit WHERE action='rename-flow' ORDER BY id")).rows;
  await db.query(await readFile(new URL(migration,sqlDir),'utf8'));
  assert.deepEqual(await names(),[{flow_id:'A',title:first.title},{flow_id:'B',title:first.title}]);
  assert.deepEqual(await events(),[{resource:'A',actor:'system/knowledge-link'}]);
  await initializeKnowledge(db);
  await initializeKnowledge(db);
  assert.equal((await names()).find(n=>n.flow_id==='legacy')?.title,'Legacy knowledge');
  assert.deepEqual((await events()).map(e=>e.resource),['A','legacy']);
  await revise(second,'Updated secondary title');
  assert.deepEqual((await events()).map(e=>e.resource),['A','legacy']);
  const changed=await revise(first,'New canonical title');
  await revise(changed,changed.title,changed.body.replace('display','screen'));
  assert.deepEqual(await names(),[{flow_id:'A',title:changed.title},{flow_id:'B',title:changed.title},{flow_id:'legacy',title:'Legacy knowledge'}]);
  assert.deepEqual(await events(),[{resource:'A',actor:'system/knowledge-link'},{resource:'legacy',actor:'system/knowledge-link'},{resource:'A',actor:'ed'}]);
  assert.deepEqual((await db.query("SELECT payload->>'releaseId' AS id FROM job WHERE kind='purge' ORDER BY id")).rows.map(r=>r.id),['release-legacy-draft','release-old','release-old']);
  assert.deepEqual(await snapshots(),frozen);
});
