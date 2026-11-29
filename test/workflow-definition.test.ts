import assert from 'node:assert/strict';
import test from 'node:test';
import {testDb} from './test-db.ts';
import {migrate} from '../src/db.ts';
import {initializeLibrary} from '../src/admin-library.ts';
import {saveAdminWorkflow} from '../src/admin-workflow.ts';
import {readWorkflowDefinition,validateWorkflowGraph,type WorkflowGraph} from '../src/workflow-definition.ts';

test('两条条件分支可汇合；断线、循环、悬空、跳过校验和超限配置不可执行',async t=>{
  const db=await testDb();t.after(()=>db.close());await migrate(db);
  const {graph}=await readWorkflowDefinition(db);
  const branched:WorkflowGraph={
    nodes:[...graph.nodes,
      {id:'choose',type:'condition',label:'包含视频',x:60,y:32,config:{test:'hasVideo'}},
      {id:'caption',type:'instruction',label:'视频说明',x:90,y:32,config:{text:'保留原视频标题。'}}],
    edges:[{from:'start',port:'next',to:'choose'},{from:'choose',port:'true',to:'caption'},
      {from:'choose',port:'false',to:'generate'},{from:'caption',port:'next',to:'generate'},
      ...graph.edges.filter(edge=>edge.from!=='start')]
  };
  assert.deepEqual(validateWorkflowGraph(branched),branched);
  function reject(change:(copy:WorkflowGraph)=>void,reason:RegExp) {
    const copy=structuredClone(branched);change(copy);
    assert.throws(()=>validateWorkflowGraph(copy),reason);
  }
  reject(copy=>{copy.edges.splice(1,1)},/全部输出/);
  reject(copy=>{copy.edges.push(copy.edges[0])},/同一出口/);
  reject(copy=>{copy.edges[0].to='generate'},/无法从开始/);
  reject(copy=>{copy.edges[3].to='choose'},/循环/);
  reject(copy=>{copy.edges[2].to='validate'},/顺序/);
  reject(copy=>{copy.edges[0].to='missing'},/不存在/);
  reject(copy=>{copy.nodes[1].id=copy.nodes[0].id},/重复/);
  reject(copy=>{copy.nodes[4].config={test:'url'} as any},/有效的判断/);
  reject(copy=>{copy.nodes[5].config={text:'x'.repeat(2001)}},/2000/);
});

test('并发编排保存只生效一个版本，旧版可追溯，重复保存未变动的内容保留原版号',async t=>{
  const db=await testDb();t.after(()=>db.close());await migrate(db);await initializeLibrary(db);
  const admin={tenant:'test-team',id:'author'},editor={tenant:'test-team',id:'editor'};
  await db.query("INSERT INTO auth_members(tenant_key,open_id,roles) VALUES ('test-team','author',ARRAY['admin']),('test-team','editor',ARRAY['editor'])");
  const start=await readWorkflowDefinition(db);
  assert.equal(start.revision,1);
  assert.deepEqual(start.graph,validateWorkflowGraph(start.graph));
  const first=structuredClone(start.graph),second=structuredClone(start.graph);
  first.nodes[0].x=100;second.nodes[0].label='修订来源';
  await assert.rejects(saveAdminWorkflow(db,'glm',editor,{revision:1,graph:first}),{status:403});
  const results=await Promise.allSettled([first,second].map(graph=>saveAdminWorkflow(db,'glm',admin,{revision:1,graph})));
  assert.equal(results.filter(r=>r.status==='fulfilled').length,1);
  assert.equal(results.find(r=>r.status==='rejected')?.reason.status,409);
  const current=await readWorkflowDefinition(db);
  assert.equal(current.revision,2);
  assert.equal((await saveAdminWorkflow(db,'glm',admin,current)).revision,2);
  assert.deepEqual((await db.query('SELECT graph FROM admin_workflow_revision WHERE revision=1')).rows[0].graph,start.graph);
  assert.equal((await db.query("SELECT id FROM audit WHERE action='save-generation-workflow'")).rows.length,1);
});
