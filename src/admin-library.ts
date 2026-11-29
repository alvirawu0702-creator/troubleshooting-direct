import { randomUUID } from 'node:crypto';
import type { Db } from './db.ts';
import { expect } from './errors.ts';
import { audit, one, saveDraft } from './flows.ts';
import { requireRole } from './auth.ts';
import {initializeServiceSettings,readSystemServiceLinks} from './admin-service-links.ts';
import {seriesCatalog} from './field-guide-series.ts';

export type Editor = {id:string,tenant:string};

export async function initializeLibrary(db:Db) {
  await db.tx(async tx => {
    await tx.query(`CREATE TABLE IF NOT EXISTS local_admin_generations(
      request_key text PRIMARY KEY, request_hash text NOT NULL, source_id text NOT NULL REFERENCES knowledge_imports,
      method text NOT NULL, job_id text REFERENCES job, model_generation_id text REFERENCES knowledge_generations,
      draft_id text UNIQUE REFERENCES draft, created_at timestamptz NOT NULL DEFAULT now())`);
    await tx.query('ALTER TABLE local_admin_generations ADD COLUMN IF NOT EXISTS updated_at timestamptz');
    // All generations made before identity integration belonged to the local editor.
    await tx.query("ALTER TABLE local_admin_generations ADD COLUMN IF NOT EXISTS actor_id text NOT NULL DEFAULT 'local_editor'");
    await tx.query("ALTER TABLE local_admin_generations ADD COLUMN IF NOT EXISTS tenant_key text NOT NULL DEFAULT 'local_authoring'");
    await tx.query(`UPDATE local_admin_generations g SET updated_at=COALESCE(
      (SELECT max(a.created_at) FROM audit a WHERE a.resource=g.draft_id AND a.action='save-draft'),g.created_at)
      WHERE g.updated_at IS NULL`);
    // Drafts made through the standalone API have no workbench generation receipt.
    // Include them only when the recorded source proves a catalog relationship.
    await tx.query(`CREATE OR REPLACE VIEW local_admin_library_entries AS
      SELECT draft_id,method,created_at,updated_at,tenant_key FROM local_admin_generations WHERE draft_id IS NOT NULL
      UNION ALL SELECT d.id,'legacy',s.created_at,COALESCE((
        SELECT max(a.created_at) FROM audit a WHERE a.resource=d.id AND a.action='save-draft'),s.created_at),
        COALESCE((SELECT tenant_key FROM admin_workspace_identity WHERE singleton),'local_authoring')
      FROM draft d JOIN knowledge_imports s ON s.id=d.source_id JOIN kb_revision r ON r.source_id=d.source_id
      JOIN kb_flow_link l ON l.knowledge_id=r.knowledge_id AND l.flow_id=d.flow_id
      WHERE NOT EXISTS(SELECT 1 FROM local_admin_generations g WHERE g.draft_id=d.id)`);
    await initializeServiceSettings(tx);
  });
}

const sourceFields=`kr.knowledge_id AS "knowledgeId",kr.revision AS "knowledgeRevision",
  ka.revision AS "latestKnowledgeRevision",ka.status AS "knowledgeStatus",n.knowledge_id AS "titleKnowledgeId"`;
const sourceJoins=`LEFT JOIN kb_revision kr ON kr.source_id=d.source_id LEFT JOIN kb_article ka ON ka.id=kr.knowledge_id
  LEFT JOIN flow_knowledge_name n ON n.flow_id=d.flow_id`;
const libraryRows = `SELECT d.flow_id AS id,d.id AS "draftId",COALESCE(n.title,d.graph->>'title') AS title,d.revision,${sourceFields},
  d.graph->>'language' AS language,
  COALESCE(d.graph->'seriesCodes','[]'::jsonb) AS "seriesCodes",
  f.disabled,f.visibility_revision AS "visibilityRevision",f.active_release_id AS "activeReleaseId",
  CASE WHEN f.disabled THEN 'disabled'
    WHEN d.state='review' AND f.active_release_id IS NOT NULL THEN 'revision-review'
    WHEN d.state='review' THEN 'in-review'
    WHEN d.state='approved' THEN 'awaiting-publication'
    WHEN f.active_release_id IS NOT NULL THEN 'published'
    ELSE 'unpublished' END AS "publicationStatus",
  snapshot.id AS "reviewId",snapshot.publication_mode AS "publicationMode",
  d.state,d.source_id AS "sourceId",s.title AS "sourceTitle",g.method,g.created_at AS "createdAt",
  coalesce(g.updated_at,g.created_at) AS "updatedAt",
  (count(*) OVER (PARTITION BY d.flow_id))::integer AS versions,
  (row_number() OVER (PARTITION BY d.flow_id ORDER BY g.created_at,d.id))::integer AS version
  FROM local_admin_library_entries g JOIN draft d ON g.draft_id=d.id JOIN flow f ON f.id=d.flow_id
  JOIN knowledge_imports s ON s.id=d.source_id
  ${sourceJoins}
  LEFT JOIN LATERAL (SELECT id,publication_mode FROM review WHERE draft_id=d.id ORDER BY created_at DESC,id DESC LIMIT 1) snapshot ON true`;

export async function listArticles(db:Db,params:URLSearchParams) {
  const q=(params.get('q') || '').trim();
  const series=(params.get('series') || '').trim().toUpperCase();
  const knowledgeId=(params.get('knowledgeId')||'').trim();
  const status=params.get('publicationStatus') || '';
  expect(!status || ['unpublished','in-review','revision-review','awaiting-publication','published','disabled'].includes(status),422,'请选择有效的发布状态');
  expect(!series || seriesCatalog.some(item=>item.code===series),422,'请选择目录中的车系');
  const page=Number(params.get('page') ?? 1),pageSize=Number(params.get('pageSize') ?? 20);
  expect(q.length<=200 && knowledgeId.length<=128 && Number.isSafeInteger(page) && page>0 && page<=1000000 &&
    Number.isInteger(pageSize) && pageSize>0 && pageSize<=100,422,'搜索内容或分页参数无效');
  const latest=`WITH articles AS (${libraryRows}) SELECT * FROM articles WHERE version=versions
    AND (strpos(lower(coalesce(title,'')),lower($1))>0 OR strpos(lower("sourceTitle"),lower($1))>0)
    AND ($2='' OR "seriesCodes" ? $2)
    AND ($3='' OR EXISTS(SELECT 1 FROM kb_flow_link l WHERE l.flow_id=articles.id AND l.knowledge_id=$3))
    AND ($4='' OR "publicationStatus"=$4)`;
  const filters=[q,series,knowledgeId,status];
  return db.tx(async tx => {
    const count=await one(tx,`SELECT count(*)::integer AS total FROM (${latest}) matched`,filters);
    const {rows}=await tx.query(`${latest} ORDER BY "updatedAt" DESC,id LIMIT $5 OFFSET $6`,[...filters,pageSize,(page-1)*pageSize]);
    return {items:rows,total:count.total,page,pageSize};
  });
}

export async function articleVersions(db:Db,id:string) {
  const {rows}=await db.query(`${libraryRows} WHERE d.flow_id=$1 ORDER BY version DESC`,[id]);
  expect(rows.length,404,'未找到该篇排障流');
  return rows;
}

export async function articleForGeneration(tx:Db,editor:Editor,flowId?:string) {
  await requireRole(tx,editor.tenant,editor.id,['editor','admin']);
  if (flowId) {
    await one(tx,`SELECT f.id FROM flow f WHERE f.id=$1 AND EXISTS (
      SELECT FROM draft d JOIN local_admin_library_entries g ON g.draft_id=d.id WHERE d.flow_id=f.id)
      FOR UPDATE OF f`,[flowId]);
    return flowId;
  }
  const id=randomUUID();
  // The shared lock spans creation of both the flow and its library entry.
  const service=await readSystemServiceLinks(tx);
  await tx.query('INSERT INTO flow(id,slug,service_links) VALUES($1,$2,$3)',[id,'draft-'+id,JSON.stringify(service)]);
  await audit(tx,editor.id,'create-article',id);
  return id;
}

export async function readArticleDraft(db:Db,id:string) {
  const {defaults,knowledge_title,...saved}=await one(db,`SELECT d.*,f.disabled,f.service_links AS defaults,n.title AS knowledge_title,${sourceFields},
    snapshot.id AS "reviewId",snapshot.publication_mode AS "publicationMode"
    FROM draft d JOIN flow f ON f.id=d.flow_id ${sourceJoins} LEFT JOIN LATERAL
    (SELECT id,publication_mode FROM review WHERE draft_id=d.id ORDER BY created_at DESC,id DESC LIMIT 1) snapshot ON true WHERE d.id=$1`,[id]);
  if(saved.titleKnowledgeId) saved.graph.title=knowledge_title;
  if(saved.state==='editing') saved.graph.service=defaults;
  return saved;
}

export async function editArticleDraft(db:Db,id:string,body:any,editor:Editor) {
  return db.tx(async tx => {
    const draft=await saveDraft(tx,id,body,editor.id,editor.tenant);
    const changed=await tx.query('UPDATE local_admin_generations SET updated_at=now() WHERE draft_id=$1 RETURNING draft_id',[id]);
    if(!changed.rows.length) await one(tx,'SELECT draft_id FROM local_admin_library_entries WHERE draft_id=$1',[id]);
    return draft;
  });
}
