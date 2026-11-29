import {createHash} from 'node:crypto';
import {requireRole} from './auth.ts';
import {articleForGeneration,type Editor} from './admin-library.ts';
import type {Db} from './db.ts';
import {rebuildDocumentDraft} from './document-rebuild.ts';
import {expect,nonempty} from './errors.ts';
import {audit,createDraft,one} from './flows.ts';
import {hydrateLegacyInstructions} from './step-instructions.ts';
import {usesDocumentRules} from './glm-draft.ts';
import {lockKnowledgeSource} from './knowledge-generation-source.ts';

// Keep the selected historical version tied to its own successful full-document input.
// User edits live in d.graph. Rebuilding always reads the separately stored generation.
const sourceQuery=`FROM draft d JOIN local_admin_generations g ON g.draft_id=d.id AND g.source_id=d.source_id
  JOIN knowledge_generations k ON k.id=g.model_generation_id AND k.import_id=g.source_id
  JOIN knowledge_imports s ON s.id=d.source_id
  WHERE d.id=$1 AND g.tenant_key=$2 AND k.state='ready' AND s.state='ready'
    AND k.full_document_config IS NOT NULL AND jsonb_typeof(k.suggestion->'steps')='array'`;

export async function hasRebuildSource(db:Db,draftId:string,tenant:string) {
  return (await db.query('SELECT 1 '+sourceQuery+` AND NOT EXISTS (
    SELECT 1 FROM kb_revision r JOIN kb_article a ON a.id=r.knowledge_id WHERE r.source_id=s.id AND a.status='disabled')`,
    [draftId,tenant])).rows.length>0;
}

export async function presentDraftInstructions(db:Db,draft:any,tenant:string) {
  if(draft.edit_base_release_id || draft.state!=='editing' || !Array.isArray(draft.graph?.steps) ||
      !draft.graph.steps.some((step:any)=>step && (!Array.isArray(step.bodyLayout) || (draft.graph.completionRulesVersion!==1 && step.kind==='stop')))) return draft.graph;
  const {rows:[source]}=await db.query(`SELECT s.blocks,k.suggestion
    FROM local_admin_generations g JOIN knowledge_imports s ON s.id=g.source_id
    LEFT JOIN knowledge_generations k ON k.id=g.model_generation_id AND k.import_id=s.id AND k.state='ready'
    WHERE g.draft_id=$1 AND s.id=$2 AND g.tenant_key=$3 AND s.state='ready'`,[draft.id,draft.source_id,tenant]);
  return hydrateLegacyInstructions(draft.graph,source?.blocks ?? [],source?.suggestion);
}

export async function rebuildArticleVersion(db:Db,draftId:string,requestKey:unknown,editor:Editor) {
  const key=nonempty(requestKey,'requestKey',128);
  const fingerprint=createHash('sha256').update(JSON.stringify(['rebuild',draftId,editor.tenant,editor.id])).digest('hex');
  return db.tx(async tx=>{
    await requireRole(tx,editor.tenant,editor.id,['editor','admin']);
    const {rows:[source]}=await tx.query(`SELECT d.flow_id,d.graph->>'language' AS language,s.id,s.title,s.blocks,k.id AS generation,k.suggestion,k.template_version `+
      sourceQuery,[draftId,editor.tenant]);
    expect(source,404,'该版本没有可以按新版规则另存的全文生成底稿');
    await tx.query('SELECT pg_advisory_xact_lock(hashtext($1))',['admin-generation-request/'+key]);
    const {rows:[prior]}=await tx.query('SELECT request_hash,draft_id,method FROM local_admin_generations WHERE request_key=$1',[key]);
    if(prior) {
      expect(prior.method==='rebuild' && prior.request_hash===fingerprint && prior.draft_id,409,'请求标识已用于其他版本或编辑会话');
      return {id:prior.draft_id};
    }
    await lockKnowledgeSource(tx,{sourceId:source.id});
    await articleForGeneration(tx,editor,source.flow_id);
    await tx.query(`INSERT INTO local_admin_generations
      (request_key,request_hash,source_id,method,model_generation_id,actor_id,tenant_key,run_state,target_flow)
      VALUES ($1,$2,$3,'rebuild',$4,$5,$6,'succeeded',$7)`,
      [key,fingerprint,source.id,source.generation,editor.id,editor.tenant,source.flow_id]);
    const graph=rebuildDocumentDraft(source.suggestion,source.title,source.blocks,usesDocumentRules(source.template_version));
    if(source.language && source.language!=='und')graph.language=source.language;
    const draft=await createDraft(tx,editor.id,source.flow_id,{sourceId:source.id,graph},editor.tenant);
    await tx.query('UPDATE local_admin_generations SET draft_id=$2,updated_at=now() WHERE request_key=$1',[key,draft.id]);
    await audit(tx,editor.id,'rebuild-article',draft.id,{fromDraft:draftId,modelGeneration:source.generation});
    return {id:draft.id};
  });
}
