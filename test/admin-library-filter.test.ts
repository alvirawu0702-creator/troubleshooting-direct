import assert from 'node:assert/strict';
import test from 'node:test';
import {initializeLibrary,listArticles} from '../src/admin-library.ts';
import {migrate} from '../src/db.ts';
import {testDb} from './test-db.ts';

test('车系与关键词只匹配最新草稿，按篇计数后分页，旧稿和未分配车系仍可查找',async t=>{
  const db=await testDb();
  t.after(()=>db.close());
  await migrate(db);
  await initializeLibrary(db);
  await db.query(`INSERT INTO knowledge_imports(id,created_by,request_key,kind,title,source_key,source_hash,filename)
    VALUES ('s','local_editor','s','text','公开维修指南','key','hash','guide')`);
  await db.query("INSERT INTO flow(id,slug,service_links) VALUES ('a','a','{}'),('b','b','{}'),('c','c','{}')");
  const drafts=[
    {id:'a1',flow:'a',graph:{title:'旧版',seriesCodes:['K145']}},
    {id:'a2',flow:'a',graph:{title:'前刹',seriesCodes:['K135','K106']}},
    {id:'b1',flow:'b',graph:{title:'后刹',seriesCodes:['K135']}},
    {id:'c1',flow:'c',graph:{title:'旧资料'}},
  ];
  for (const [index,draft] of drafts.entries()) {
    await db.query('INSERT INTO draft(id,flow_id,source_id,owner_id,graph) VALUES ($1,$2,\'s\',\'local_editor\',$3)',
      [draft.id,draft.flow,JSON.stringify(draft.graph)]);
    await db.query(`INSERT INTO local_admin_generations(request_key,request_hash,source_id,method,draft_id,created_at)
      VALUES ($1,'hash','s','local',$1,$2)`,[draft.id,new Date(2026,0,index+1)]);
  }
  const list=(query:string)=>listArticles(db,new URLSearchParams(query));
  assert.equal((await list('')).total,3);
  assert.equal((await list('series=K145')).total,0);
  assert.equal((await list('series=K106&q=公开维修')).items[0].draftId,'a2');
  assert.equal((await list('series=K106&q=后刹')).total,0);
  const first=await list('series=k135&pageSize=1');
  assert.equal(first.total,2);
  assert.equal(first.items[0].id,'b');
  const second=await list('series=K135&page=2&pageSize=1');
  assert.equal(second.items[0].versions,2);
  assert.deepEqual(second.items[0].seriesCodes,['K135','K106']);
  assert.deepEqual((await list('q=旧资料')).items[0].seriesCodes,[]);
  await assert.rejects(list('series=invalid'),{status:422});
  assert.equal((await list('publicationStatus=unpublished&pageSize=1')).total,3);
  await db.query("UPDATE draft SET state='review' WHERE id='a1'");
  assert.equal((await list('publicationStatus=in-review')).total,0,'状态筛选仅匹配每篇流程的最新草稿');
  await db.query("UPDATE draft SET state='review' WHERE id='a2'");
  await db.query("UPDATE draft SET state='approved' WHERE id='b1'");
  assert.equal((await list('series=K106&q=维修&publicationStatus=in-review')).items[0].draftId,'a2');
  assert.equal((await list('publicationStatus=awaiting-publication')).items[0].draftId,'b1');
  await db.query(`INSERT INTO review(id,draft_id,flow_id,revision,source_id,graph,reviewers,submitter,state,expected_epoch)
    VALUES ('approval','a1','a',1,'s','{}','[]','editor','published',0)`);
  await db.query(`INSERT INTO flow_release(id,flow_id,review_id,summary,graph,summary_hash,graph_hash)
    VALUES ('release','a','approval','{}','{}','sha','sha')`);
  await db.query("UPDATE flow SET active_release_id='release' WHERE id='a'");
  assert.equal((await list('publicationStatus=revision-review')).items[0].publicationStatus,'revision-review');
  assert.equal((await list('publicationStatus=published')).total,0);
  await db.query("UPDATE draft SET state='editing' WHERE id='a2'");
  assert.equal((await list('publicationStatus=published')).items[0].id,'a');
  await db.query("UPDATE flow SET disabled=true WHERE id='a'");
  assert.equal((await list('publicationStatus=disabled')).items[0].publicationStatus,'disabled');
  assert.equal((await list('publicationStatus=published')).total,0);
  await assert.rejects(list('publicationStatus=invalid'),{status:422});
});
