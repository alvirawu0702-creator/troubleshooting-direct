import {createHash} from 'node:crypto';
import type {Db} from './db.ts';
import type {Editor} from './admin-library.ts';
import {requireRole} from './auth.ts';
import {expect,nonempty} from './errors.ts';
import {one,audit,releaseEvents} from './flows.ts';
import {enqueue} from './jobs.ts';

// Include verifiable standalone-API drafts created since the most recent import backfill.
const affectedFlows=`SELECT flow_id FROM kb_flow_link WHERE knowledge_id=$1
  UNION SELECT d.flow_id FROM draft d JOIN kb_revision r ON r.source_id=d.source_id WHERE r.knowledge_id=$1
  UNION SELECT v.flow_id FROM review v JOIN kb_revision r ON r.source_id=v.source_id WHERE r.knowledge_id=$1`;
async function impact(tx:Db,article:{id:string,title:string,revision:number}) {
  const {rows}=await tx.query(`SELECT f.id,f.slug,f.epoch,
    COALESCE((SELECT CASE WHEN d.graph->>'customTitle'='true' THEN d.graph->>'title' ELSE COALESCE(n.title,d.graph->>'title') END
      FROM draft d LEFT JOIN local_admin_generations g ON g.draft_id=d.id
      LEFT JOIN knowledge_imports k ON k.id=d.source_id WHERE d.flow_id=f.id
      ORDER BY COALESCE(g.created_at,k.created_at) DESC NULLS LAST,d.id DESC LIMIT 1),n.title,f.slug) AS title,
    (NOT f.disabled AND EXISTS (SELECT FROM flow_release v WHERE v.flow_id=f.id AND v.withdrawn_at IS NULL)) AS published,
    EXISTS (SELECT FROM kb_flow_link l WHERE l.flow_id=f.id AND l.knowledge_id<>$1
      UNION ALL SELECT FROM draft d JOIN kb_revision kr ON kr.source_id=d.source_id
        WHERE d.flow_id=f.id AND kr.knowledge_id<>$1
      UNION ALL SELECT FROM review v JOIN kb_revision kr ON kr.source_id=v.source_id
        WHERE v.flow_id=f.id AND kr.knowledge_id<>$1) AS shared
    FROM flow f LEFT JOIN flow_knowledge_name n ON n.flow_id=f.id WHERE f.id IN (${affectedFlows}) ORDER BY f.id`,[article.id]);
  const token=createHash('sha256').update(JSON.stringify([article.id,article.revision,rows])).digest('hex');
  return {id:article.id,title:article.title,revision:article.revision,
    flows:rows.map(({id,title,published,shared})=>({id,title,published,shared})),token};
}
export function knowledgeDeleteImpact(db:Db,actor:Editor,id:string){
  return db.tx(async tx=>{
    await requireRole(tx,actor.tenant,actor.id,['admin']);
    const article=await one(tx,'SELECT id,title,revision FROM kb_article WHERE id=$1 AND deleted_at IS NULL FOR SHARE',[id]);
    return impact(tx,article);
  });
}

export async function deleteKnowledge(db:Db,actor:Editor,id:string,confirmation:unknown){
  const token=nonempty(confirmation,'token',128);
  const changed=await db.tx(async tx=>{
    await requireRole(tx,actor.tenant,actor.id,['admin']);
    const article=await one(tx,'SELECT * FROM kb_article WHERE id=$1 FOR UPDATE',[id]);
    if(article.deleted_at){
      expect(token===article.deletion_token,404,'知识已删除');
      return false;
    }
    // Originals can be shared by several knowledge records. Lock before deciding which ones retire.
    const {rows:roots}=await tx.query(`SELECT k.id FROM knowledge_imports k WHERE EXISTS
      (SELECT FROM kb_revision r WHERE r.knowledge_id=$1 AND
        k.id IN (r.source_id,r.original_import_id))
      ORDER BY k.id FOR UPDATE`,[id]);
    const rootIds=roots.map(s=>s.id);
    const {rows:copies}=await tx.query('SELECT id FROM knowledge_imports WHERE reparsed_from=ANY($1::text[]) ORDER BY id FOR UPDATE',[rootIds]);
    await tx.query(`SELECT f.id FROM flow f WHERE f.id IN (${affectedFlows}) ORDER BY f.id FOR UPDATE`,[id]);
    const confirmed=await impact(tx,article);
    expect(confirmed.token===token,409,'知识或关联排障流已发生变化，请重新确认删除范围');
    const ids=confirmed.flows.map(f=>f.id);
    const retire=(await tx.query(`SELECT k.id FROM knowledge_imports k WHERE k.id=ANY($1::text[])
      AND NOT EXISTS (SELECT FROM kb_revision r JOIN kb_article a ON r.knowledge_id=a.id
        WHERE a.id<>$2 AND a.deleted_at IS NULL AND
          (k.id IN (r.source_id,r.original_import_id) OR k.reparsed_from=r.original_import_id))
      AND NOT EXISTS (SELECT FROM draft d WHERE d.source_id=k.id AND NOT(d.flow_id=ANY($3::text[])))
      AND NOT EXISTS (SELECT FROM review v WHERE v.source_id=k.id AND NOT(v.flow_id=ANY($3::text[])))`,
      [rootIds.concat(copies.map(s=>s.id)),id,ids])).rows.map(r=>r.id);
    const {rows:releases}=await tx.query('SELECT r.id,r.flow_id,f.slug FROM flow_release r JOIN flow f ON f.id=r.flow_id WHERE f.id=ANY($1::text[]) ORDER BY r.id',[ids]);
    for(const release of releases) await enqueue(tx,'purge','delete/'+release.id,{releaseId:release.id,slug:release.slug});
    for(const flow of (await tx.query('SELECT id,slug,epoch FROM flow WHERE id=ANY($1::text[]) ORDER BY id',[ids])).rows) {
      await audit(tx,actor.id,'delete-flow',flow.id,{knowledgeId:id,slug:flow.slug,epoch:flow.epoch,
        releaseIds:releases.filter(r=>r.flow_id===flow.id).map(r=>r.id)});
    }
    const {rows:receipts}=await tx.query(`SELECT request_key,job_id FROM local_admin_generations
      WHERE source_id=ANY($1::text[]) OR target_flow=ANY($2::text[]) OR draft_id IN
      (SELECT id FROM draft WHERE flow_id=ANY($2::text[])) FOR UPDATE`,[retire,ids]);
    const keys=receipts.map(r=>r.request_key);
    await tx.query('DELETE FROM local_admin_generation_aliases WHERE canonical_key=ANY($1::text[])',[keys]);
    await tx.query('DELETE FROM local_admin_generations WHERE request_key=ANY($1::text[])',[keys]);
    await tx.query(`DELETE FROM job WHERE (kind IN ('notify','publish') AND payload->>'reviewId' IN
        (SELECT id FROM review WHERE flow_id=ANY($1::text[])))
      OR id=ANY($2::text[]) OR (kind='import' AND dedup=ANY($3::text[]))
      OR (kind='model' AND dedup IN (SELECT id FROM knowledge_generations WHERE import_id=ANY($3::text[])))`,
      [ids,receipts.flatMap(r=>r.job_id?[r.job_id]:[]),retire]);
    await tx.query('DELETE FROM kb_flow_link WHERE flow_id=ANY($1::text[])',[ids]);
    await tx.query('UPDATE flow SET active_release_id=NULL WHERE id=ANY($1::text[])',[ids]);
    await tx.query('DELETE FROM flow_release WHERE flow_id=ANY($1::text[])',[ids]);
    await tx.query('DELETE FROM review WHERE flow_id=ANY($1::text[])',[ids]);
    await tx.query('DELETE FROM draft WHERE flow_id=ANY($1::text[])',[ids]);
    await tx.query('DELETE FROM flow WHERE id=ANY($1::text[])',[ids]);
    await tx.query('DELETE FROM knowledge_policies WHERE import_id=ANY($1::text[])',[retire]);
    await tx.query("UPDATE knowledge_imports SET state='deleted' WHERE id=ANY($1::text[])",[retire]);
    await tx.query("UPDATE kb_article SET deleted_at=now(),status='disabled',deletion_token=$2 WHERE id=$1",[id,token]);
    await audit(tx,actor.id,'kb-delete',id,{revision:article.revision,flowIds:ids});
    return releases.length>0;
  });
  if(changed)releaseEvents.emit('published',db);
  return {id,deleted:true};
}
