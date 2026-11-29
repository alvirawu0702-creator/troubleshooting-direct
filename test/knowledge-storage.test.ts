import assert from 'node:assert/strict';
import test from 'node:test';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {testDb} from './test-db.ts';
import {migrate} from '../src/db.ts';
import {initializeKnowledge,knowledgeVisibility,listKnowledge,readKnowledge,saveKnowledge,stageKnowledgeImport} from '../src/admin-knowledge.ts';
import {blocksToKnowledgeHtml,knowledgeBody} from '../src/knowledge-body.ts';

test('独立知识可保存版本、搜索、并发校验，禁用不级联，历史导入可重入回填',async t=>{
  const db=await testDb(),dir=await mkdtemp(join(tmpdir(),'kb-storage-')),before=process.env.OBJECT_DIR;
  process.env.OBJECT_DIR=dir;t.after(async()=>{if(before)process.env.OBJECT_DIR=before;else delete process.env.OBJECT_DIR;await db.close();await rm(dir,{recursive:true,force:true})});
  await migrate(db);await db.query("INSERT INTO auth_members VALUES ('t','a',ARRAY['admin'],TRUE),('t','e',ARRAY['editor'],TRUE)");
  const admin={tenant:'t',id:'a'},editor={tenant:'t',id:'e'};
  const imported=await stageKnowledgeImport(db,editor,{kind:'html',content:'<h2>The examination</h2><p>Check the <b>brake</b>.</p><script>secret</script><table><tr><td>row A</td></tr></table>',title:'Brake',requestKey:'first'});
  assert.match(imported.body,/<table>/);assert.doesNotMatch(imported.body,/script|secret/);
  await initializeKnowledge(db);
  assert.equal((await listKnowledge(db,new URLSearchParams())).total,0);
  const form={title:'Brake',category:'Throttle and Brake',body:imported.body,importId:imported.importId,requestKey:'create'};
  const a=await saveKnowledge(db,editor,undefined,form);
  assert.equal(a.source,'HTML');assert.deepEqual(a.flowIds,[]);assert.equal(a.revision,1);
  assert.equal((await saveKnowledge(db,editor,undefined,form)).id,a.id);
  assert.equal((await saveKnowledge(db,editor,a.id,{...form,body:a.body,revision:1})).revision,1);
  const edit=await saveKnowledge(db,editor,a.id,{...form,title:'Brake V2',body:a.body.replace('row A','new text'),revision:1});
  assert.equal(edit.revision,2);assert.notEqual(a.sourceId,edit.sourceId);
  const frozen=await db.query('SELECT blocks FROM knowledge_imports WHERE id=$1',[a.sourceId]);
  assert.match(JSON.stringify(frozen.rows),/row A/);assert.doesNotMatch(JSON.stringify(frozen.rows),/new text/);
  await assert.rejects(()=>saveKnowledge(db,editor,a.id,{...form,revision:1}),/其他编辑/);
  await assert.rejects(()=>knowledgeVisibility(db,editor,a.id,false),/无权/);
  await knowledgeVisibility(db,admin,a.id,false);
  const filtered=await listKnowledge(db,new URLSearchParams({status:'disabled',category:'Throttle and Brake',q:'brake'}));assert.equal(filtered.total,1);assert.equal(filtered.categories.length,11);
  assert.equal((await readKnowledge(db,a.id)).status,'disabled');
  await db.query("UPDATE kb_category SET name='Brake and throttle' WHERE code='throttle-brake'");
  const renamed=await readKnowledge(db,a.id);
  assert.equal(renamed.category,'Brake and throttle');assert.equal(renamed.categoryCode,'throttle-brake');
  assert.equal((await listKnowledge(db,new URLSearchParams({category:'Brake and throttle'}))).total,1);
  assert.equal((await db.query('SELECT category FROM kb_revision WHERE knowledge_id=$1 AND revision=1',[a.id])).rows[0].category,'Throttle and Brake');
  await db.query(`INSERT INTO knowledge_imports(id,created_by,request_key,kind,title,source_key,source_hash,filename,state,blocks)
    VALUES ('old','test','old','text','旧稿','missing','missing','a','ready','[{"id":"b1","kind":"paragraph","text":"旧的正文"}]')`);
  await db.query(`INSERT INTO knowledge_imports(id,created_by,request_key,kind,title,source_key,source_hash,filename,state,blocks,reparsed_from)
    VALUES ('old2','test','old2','text','旧稿','missing','missing','a','ready','[{"id":"b1","kind":"paragraph","text":"第二个解析版本"}]','old')`);
  await initializeKnowledge(db);await initializeKnowledge(db);
  const old=await listKnowledge(db,new URLSearchParams({category:'uncategorized'}));assert.equal(old.total,1);assert.equal(old.items[0].revision,2);assert.equal(old.totalCount,2);
});

test('Word 列表原件保留编号，正文仅显示一枚原生标记；用户输入的序号仍属正文',()=>{
  const pos=(paragraph:number,ordered:boolean,index:number)=>({paragraph,list:{group:1,level:1,index,ordered}});
  const source={id:'word',blocks:[
    {id:'b1',kind:'paragraph' as const,text:'• Note: Keep the vehicle stationary.',word:pos(1,false,1)},
    {id:'b2',kind:'paragraph' as const,text:'3. Inspect the brake.',word:pos(2,true,3),generatedMarker:'3.'},
    {id:'b3',kind:'paragraph' as const,text:'2. The manual names this mode.',word:pos(3,true,4),generatedMarker:''}
  ]};
  const body=blocksToKnowledgeHtml(source);
  assert.doesNotMatch(body,/• Note|3\. Inspect/);assert.match(body,/<li value="3">/);assert.match(body,/2\. The manual/);
  const saved=knowledgeBody(body,source,undefined);
  assert.match(saved.body,/<li value="3">/);assert.equal(saved.blocks[0].text,source.blocks[0].text);
  assert.equal(saved.blocks[1].text,source.blocks[1].text);
});

test('保留 Word 表格、图片和视频的可追溯位置，拒绝伪造素材引用',()=>{
  const source={id:'source-1',blocks:[
    {id:'b1',kind:'heading' as const,text:'Check',word:{paragraph:1,headingLevel:2}},
    {id:'b2',kind:'image' as const,text:'Diagram',assetId:'asset1',word:{paragraph:2,cell:{table:1,row:1,column:1,span:1}}},
    {id:'b3',kind:'link' as const,text:'Video',url:'https://youtu.be/x',word:{paragraph:3}}
  ]};
  const parsed=knowledgeBody(blocksToKnowledgeHtml(source),source,undefined);
  assert.match(parsed.body,/<table>/);assert.match(parsed.body,/data-kb-video/);
  assert.equal(parsed.blocks.find(b=>b.id==='b2')?.assetId,'asset1');
  assert.equal(parsed.blocks.find(b=>b.id==='b2')?.word?.cell?.column,1);
  assert.doesNotMatch(knowledgeBody(parsed.body+'<img data-kb-asset="other" src="/admin/api/knowledge/media/other/missing"><script>bad()</script>',source,{...source,blocks:parsed.blocks}).body,/other|bad\(/);
});
