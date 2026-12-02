import {inheritedTitleJoin} from './flow-title.ts';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { createAdminIdentity } from './admin-identity.ts';
import type { Db } from './db.ts';
import { expect } from './errors.ts';
import { decide, one, publishDirectly, requirePlayableGraph, resolveGraph, reviewArticleGraph, submit, submitConfiguredReview } from './flows.ts';
import type { FlowGraph } from './graph.ts';
import { readBlocks, readOriginal } from './intake.ts';
import { retryJob } from './jobs.ts';
import { readMedia } from './media.ts';
import {publishStatus} from './field-guide-publisher.ts';

type Identity = Pick<Awaited<ReturnType<typeof createAdminIdentity>>, 'authorize'> & {
  settings():{mode:string;tenantKey:string};
};
type ReadBody = (request:IncomingMessage, limit:number) => Promise<Record<string, unknown>>;
const editing = ['admin', 'editor'];
const reviewing = ['admin', 'reviewer'];

function json(res:ServerResponse, value:unknown) {
  res.writeHead(200, {'Content-Type':'application/json; charset=utf-8'}).end(JSON.stringify(value));
  return true;
}

function binary(res:ServerResponse, item:{bytes:Buffer, mime:string}) {
  res.writeHead(200, {'Content-Type':item.mime, 'Content-Length':item.bytes.length}).end(item.bytes);
  return true;
}

export async function handleAdminReviews(db:Db, identity:Identity, req:IncomingMessage, res:ServerResponse,
  path:string, readBody:ReadBody,presentInstructions?:Parameters<typeof submit>[5]):Promise<boolean> {
  const reviewers = path === '/admin/api/reviewers';
  const assigned = path === '/admin/api/reviews';
  const draft = /^\/admin\/api\/drafts\/([a-f\d-]{36})\/(reviews|publish)$/.exec(path);
  const review = /^\/admin\/api\/reviews\/([a-f\d-]{36})(?:\/(original|preview|decisions|cancel|status)|\/media\/([\w.-]{1,128})|\/notifications\/([a-f\d-]{36})\/retry)?$/.exec(path);
  if (!reviewers && !assigned && !draft && !review) return false;

  const action = review?.[2];
  const assetId = review?.[3];
  const jobId = review?.[4];
  const write = Boolean(draft || jobId || action === 'decisions' || action === 'cancel' || action === 'preview');
  expect(req.method === (write ? 'POST' : 'GET'), 405, '审核接口请求方法错误');
  const roles = draft || reviewers ? editing : jobId || action === 'cancel' ? ['admin']
    : assigned || action === 'decisions' ? reviewing : [];
  const actor = await identity.authorize(req, roles, write);
  if(draft?.[2]==='publish') {
    const body=await readBody(req,65536);
    return json(res,await publishDirectly(db,draft[1],actor.id,actor.tenant,body.revision,presentInstructions));
  }
  const config = identity.settings();
  const connected=config.mode==='feishu' && config.tenantKey===actor.tenant;
  const readSnapshot=review && !jobId && (!write || action==='preview');
  expect(connected || readSnapshot,409,'请在系统设置中完成飞书身份验证后使用审核功能');

  if (reviewers) {
    const members = await db.query(`SELECT open_id AS id FROM auth_members WHERE active AND tenant_key=$1
      AND roles && ARRAY['reviewer','admin']::text[] ORDER BY open_id`, [actor.tenant]);
    return json(res, members.rows);
  }
  if (assigned) {
    const rows = await db.query(`SELECT r.id,r.revision,r.state,COALESCE(n.title,r.graph->>'title') AS title,r.draft_id AS "draftId",r.created_at AS "createdAt"
      FROM review r ${inheritedTitleJoin('r')} WHERE r.reviewers @> $1::jsonb AND r.tenant_key=$2
      ORDER BY (r.state='pending') DESC,r.created_at DESC,r.id`,[JSON.stringify([actor.id]),actor.tenant]);
    return json(res, rows.rows);
  }
  if (draft) {
    const body = await readBody(req, 65536);
    return json(res, await submitConfiguredReview(db,draft[1],actor.id,actor.tenant,body.revision,presentInstructions));
  }

  const id = review![1];
  if (action === 'decisions' || action === 'cancel') {
    return json(res, await decide(db, id, actor.id, await readBody(req, 1024 * 1024), actor.tenant, action === 'cancel'));
  }
  if (jobId) {
    const job = await db.tx(async tx => {
      await one(tx, `SELECT id FROM job WHERE id=$1 AND kind='notify' AND payload->>'reviewId'=$2
        AND payload->>'tenant'=$3 FOR UPDATE`, [jobId, id, actor.tenant]);
      return retryJob(tx, jobId, actor.id, actor.tenant);
    });
    return json(res, job);
  }

  const fields=action==='status' ? 'r.state,r.reviewers' : 'r.*,r.reviewer_names AS "reviewerNames",r.vote_reasons AS "voteReasons"';
  const {activeRelease,requiredSequence,siteEligible,knowledgeTitle,...snapshot} = await one(db,`SELECT ${fields},r.publication_mode AS "publicationMode",f.slug AS "flowSlug",f.disabled,n.title AS "knowledgeTitle",
    f.active_release_id AS "activeRelease",active.id AS "releaseId",
    (active.direct_link OR jsonb_array_length(COALESCE(active.summary->'seriesCodes','[]'::jsonb))>0) AS "siteEligible",
    (SELECT max(a.id) FROM audit a WHERE (a.resource=active.id AND a.action='publish')
      OR (a.resource=f.id AND a.action IN ('enable-flow','disable-flow','offline','rollback','withdraw','rename-flow'))) AS "requiredSequence"
    FROM review r JOIN flow f ON f.id=r.flow_id ${inheritedTitleJoin('r')}
    LEFT JOIN flow_release active ON active.review_id=r.id
    WHERE r.id=$1 AND r.tenant_key=$2`,[id,actor.tenant]);
  expect(connected || snapshot.publicationMode==='direct',409,'请在系统设置中完成飞书身份验证后使用审核功能');
  const isAdmin = actor.roles.includes('admin');
  const isAssigned = snapshot.reviewers.includes(actor.id) && actor.roles.some(role => reviewing.includes(role));
  expect(isAssigned || actor.roles.some(role => editing.includes(role)), 403, '无权读取本次审核');
  const siteState=snapshot.disabled ? 'disabled'
    : !snapshot.releaseId || !siteEligible || snapshot.releaseId!==activeRelease ? 'inactive'
    : publishStatus.state==='unconfigured' && !publishStatus.siteOrigin ? 'unconfigured'
    : publishStatus.state==='retrying' ? 'retrying'
    : requiredSequence!=null && publishStatus.syncedThrough!==undefined && publishStatus.syncedThrough>=Number(requiredSequence) ? 'visible' : 'syncing';
  const site={siteState,siteOrigin:publishStatus.siteOrigin};
  if(action==='status')return json(res,{state:snapshot.state,...site,...(knowledgeTitle!=null && {title:knowledgeTitle})});
  if(knowledgeTitle!=null)snapshot.graph={...snapshot.graph,title:knowledgeTitle};
  const graph:FlowGraph = snapshot.graph;
  if (assetId) {
    expect(graph.steps.some(step => step.media?.some(ref => ref.assetId === assetId)), 404, '快照未引用此素材');
    return binary(res, await readMedia(db, assetId, false));
  }
  if (action === 'original') {
    const original = await readOriginal(db, snapshot.source_id);
    res.setHeader('Content-Disposition', "attachment; filename*=UTF-8''" + encodeURIComponent(original.filename).replace(/'/g, '%27'));
    return binary(res, original);
  }
  if (action === 'preview') {
    requirePlayableGraph(graph);
    const body = await readBody(req, 65536);
    const article=await reviewArticleGraph(db,graph,snapshot.source_id);
    return json(res, await resolveGraph(db, article, body.answers));
  }
  const sourceBlocks = await readBlocks(db, snapshot.source_id);
  const notices = await db.query(`SELECT id,payload->>'recipient' AS recipient,coalesce((payload->>'returned')::boolean,false) AS returned,
    state,attempts,last_error AS error,(result->>'delivered')::boolean AS delivered
    FROM job WHERE kind='notify' AND payload->>'reviewId'=$1 AND payload->>'tenant'=$2
    ORDER BY returned,recipient,id`, [id, actor.tenant]);
  const canEditPublished=snapshot.state==='published' && !snapshot.disabled && Boolean(snapshot.releaseId)
    && snapshot.releaseId===activeRelease && actor.roles.some(role=>editing.includes(role));
  return json(res, {...snapshot, ...site, sourceBlocks, canEditPublished, canDecide:snapshot.state === 'pending' && isAssigned && !snapshot.votes[actor.id],
    canCancel:snapshot.state === 'pending' && isAdmin,
    notifications:notices.rows.map(notice => ({...notice, canRetry:isAdmin && notice.state === 'failed'}))});
}
