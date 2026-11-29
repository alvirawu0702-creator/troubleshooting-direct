import type {Db} from './db.ts';
import {expect,nonempty} from './errors.ts';
import {one} from './flows.ts';
import {lockKnowledgeSource} from './knowledge-generation-source.ts';
import {validateWorkflowGraph} from './workflow-definition.ts';
import {evaluateWorkflow} from './workflow-evaluation.ts';

export function previewWorkflow(db:Db,body:any) {
  const graph=validateWorkflowGraph(body?.graph);
  const knowledgeId=nonempty(body?.knowledgeId,'知识 ID',128);
  const revision=body.revision;
  expect(Number.isSafeInteger(revision)&&revision>0,422,'请选择知识版本');
  return db.tx(async tx=>{
    const source=await lockKnowledgeSource(tx,{knowledgeId,revision});
    const {blocks}=await one(tx,"SELECT blocks FROM knowledge_imports WHERE id=$1 AND state='ready'",[source.source_id]);
    return evaluateWorkflow(graph,blocks);
  });
}
