import type {Db} from './db.ts';
import {expect} from './errors.ts';

// One workspace per database. source_id is an immutable revision snapshot shared with
// draft, review and release history. Hold the article lock through the caller's transaction.
export async function lockKnowledgeSource(tx:Db, by:{sourceId:string}|{knowledgeId:string,revision:number}) {
  const explicit='knowledgeId' in by;
  const {rows:[source]}=await tx.query(`SELECT a.id,a.title,a.status,a.deleted_at,r.revision,r.source_id
    FROM kb_revision r JOIN kb_article a ON a.id=r.knowledge_id
    WHERE `+(explicit?'r.knowledge_id=$1 AND r.revision=$2':'r.source_id=$1')+' FOR UPDATE OF a',
    explicit?[by.knowledgeId,by.revision]:[by.sourceId]);
  if(explicit) expect(source,404,'未找到所选知识修订');
  else if(!source){
    // An uploaded original can be edited before saving. Only its saved revision is valid
    // for new knowledge-backed runs; the original alone cannot identify that revision.
    const original=await tx.query(`SELECT 1 FROM knowledge_imports s WHERE s.id=$1 AND (
      EXISTS (SELECT 1 FROM kb_revision r WHERE r.original_import_id IN (s.id,s.reparsed_from) OR r.source_id=s.reparsed_from)
      OR EXISTS (SELECT 1 FROM kb_staged_import t WHERE t.import_id IN (s.id,s.reparsed_from)))`,[by.sourceId]);
    expect(!original.rows.length,409,'请先保存知识，再从知识详情选择已保存的知识版本生成');
  }
  if(source) {
    expect(!source.deleted_at,404,'来源知识已删除');
    expect(source.status==='enabled',409,'这篇知识已禁用，无法创建或重新生成排障流');
  }
  return source;
}

export async function linkKnowledgeFlow(tx:Db,knowledgeId:string,flowId:string) {
  await tx.query('INSERT INTO kb_flow_link(knowledge_id,flow_id) VALUES($1,$2) ON CONFLICT DO NOTHING',[knowledgeId,flowId]);
}
