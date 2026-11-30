import { createHash, randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import type { Db } from './db.ts';
import { enqueue } from './jobs.ts';
import { requireRole } from './auth.ts';
import { expect, HttpError, nonempty } from './errors.ts';
import { preflight, publicSummary, engineerView, resolveStepWithMedia, validAnalyticsOutcome } from './graph.ts';
import {normalizeSeriesCodes} from './field-guide-series.ts';
import type { FlowGraph } from './graph.ts';
import { readBlocks } from './intake.ts';
import { ownerMediaIds } from './media.ts';
import {refreshDraftPathWarnings} from './draft-paths.ts';
import {syncToolPurchases} from './purchase-sync.ts';
import {articleLocale,articleTag,serviceHref,serviceState} from '../admin/service-links.js';
import {readApprovalSettings} from './admin-approval-settings.ts';
import {linkKnowledgeFlow,lockKnowledgeSource} from './knowledge-generation-source.ts';
import {inheritedTitleJoin} from './flow-title.ts';

export async function one(db:Db, sql:string, params:any[]) {
  const {rows} = await db.query(sql,params);
  expect(rows.length,404,'未找到记录');
  return rows[0];
}
export const catalogChanges=['publish','offline','withdraw','rollback','disable-flow','enable-flow','delete-flow','rename-flow'];
export const releaseEvents=new EventEmitter();
export async function audit(db:Db, actor:string, action:string, resource:string, info:object={}) {
  // The site consumes committed changes by audit ID. Order their ID allocation
  // across flows so a later ID cannot reach the site before an earlier commit.
  if(catalogChanges.includes(action)) await db.query("SELECT pg_advisory_xact_lock(hashtext('field-guide/catalog-audit'))");
  await db.query('INSERT INTO audit(actor,action,resource,info) VALUES($1,$2,$3,$4)',[actor,action,resource,JSON.stringify(info)]);
}
export function serviceLinks(value:any) {
  expect(value && typeof value==='object' && !Array.isArray(value),422,'需要服务入口配置。');
  const checkUrl=(s:unknown) => {
    if(s==null || s==='')return '';
    const href=serviceHref(s);
    expect(href,422,serviceState(s)==='demo'?'演示地址无法用作正式服务入口，请填写真实地址或留空。':'服务入口必须是有效的 HTTPS URL');
    return href;
  };
  const keys=['ticket','store','purchase'].filter(key=>Object.hasOwn(value,key));
  expect(keys.length,422,'请提供要配置的服务入口。');
  return Object.fromEntries(keys.map(key=>[key,checkUrl(value[key])]));
}
export async function configureFlow(db:Db,actor:string,body:any,tenant:string,id?:string) {
  const service=serviceLinks(body.service);
  return db.tx(async tx=>{
    await requireRole(tx,tenant,actor,['admin']);
    if (!id) expect(typeof body.slug==='string' && /^[a-z0-9][a-z0-9-]{0,79}$/.test(body.slug),422,'slug 不合法');
    const result=id
      ? await one(tx,'UPDATE flow SET service_links=service_links || $1::jsonb WHERE id=$2 RETURNING *',[JSON.stringify(service),id])
      : await one(tx,'INSERT INTO flow(id,slug,service_links) VALUES($1,$2,$3) RETURNING *',[randomUUID(),body.slug,JSON.stringify({ticket:'',store:'',...service})]);
    await audit(tx,actor,'configure-flow',result.id,{service});
    return result;
  });
}
function attributeEdits(graph:any, previous:any, actor:string) {
  const edited=structuredClone(graph);
  const stamp=(item:any,prior:any)=>{
    if (item?.evidence && typeof item.evidence==='object' && 'editor' in item.evidence) {
      const before=prior?.evidence;
      item.evidence.editor=before?.editor && before.note===item.evidence.note ? before.editor : actor;
    }
  };
  if (Array.isArray(edited.steps)) for (const step of edited.steps) {
    const original=Array.isArray(previous?.steps) && previous.steps.find((s:any)=>s?.id===step?.id);
    stamp(step,original); stamp(step?.end,original?.end);
    if (Array.isArray(step?.actions)) for (const a of step.actions)
      stamp(a,Array.isArray(original?.actions) && original.actions.find((p:any)=>p?.id===a?.id));
  }
  return edited;
}
export async function createDraft(db:Db,actor:string,flowId:string,body:any,tenant:string) {
  return db.tx(async tx=>{
    let graph=body.graph ?? {};
    let source=body.sourceId;
    let previousGraph=null;
    if (body.fromReleaseId) {
      const previous=await one(tx,'SELECT r.graph,r.summary,v.source_id FROM flow_release r JOIN review v ON v.id=r.review_id WHERE r.id=$1 AND r.flow_id=$2',[body.fromReleaseId,flowId]);
      previousGraph=previous.graph; graph=previous.graph; source=previous.source_id;
      if(articleTag(previous.summary.language))graph={...graph,language:previous.summary.language};
    }
    if (body.fromDraftId) {
      const prior=await one(tx,'SELECT graph,source_id FROM draft WHERE id=$1 AND flow_id=$2',[body.fromDraftId,flowId]);
      previousGraph=prior.graph; graph=prior.graph; source=prior.source_id;
    }
    nonempty(source,'sourceId');
    const knowledge=await lockKnowledgeSource(tx,{sourceId:source});
    const flow=await one(tx,'SELECT * FROM flow WHERE id=$1 FOR UPDATE',[flowId]);
    const blocks=await readBlocks(tx,source);
    expect(blocks.length,422,'请先完成原文导入');
    expect(graph && typeof graph==='object' && !Array.isArray(graph),422,'graph 须为对象');
    await requireRole(tx,tenant,actor,['editor','admin']);
    if(knowledge) await linkKnowledgeFlow(tx,knowledge.id,flowId);
    const {rows:[name]}=await tx.query('SELECT knowledge_id,title FROM flow_knowledge_name WHERE flow_id=$1',[flowId]);
    graph={...graph};
    if(previousGraph?.customTitle!==true)delete graph.customTitle;
    if(name && !graph.customTitle)graph.title=name.title;
    const seriesCodes=normalizeSeriesCodes(graph.seriesCodes??flow.series_codes);
    expect(graph.language===undefined || graph.language==='und' || articleTag(graph.language),422,'请选择有效的文章语种');
    graph={...graph,language:articleTag(graph.language) || articleLocale(graph,blocks),seriesCodes};
    if(!previousGraph && body.graph?.seriesCodes!==undefined)
      await tx.query('UPDATE flow SET series_codes=$2 WHERE id=$1',[flowId,JSON.stringify(seriesCodes)]);
    const draft=await one(tx,'INSERT INTO draft(id,flow_id,source_id,owner_id,graph) VALUES($1,$2,$3,$4,$5) RETURNING *',
      [randomUUID(),flowId,source,actor,JSON.stringify({...attributeEdits(graph,previousGraph,actor),service:flow.service_links})]);
    return name && !graph.customTitle ? {...draft,titleKnowledgeId:name.knowledge_id} : draft;
  });
}
// Writers and knowledge deletion lock the parent flow before modifying its drafts or reviews.
async function lockParentFlow(tx:Db,table:'draft'|'review',id:string) {
  await one(tx,`SELECT id FROM flow WHERE id=(SELECT flow_id FROM ${table} WHERE id=$1) FOR UPDATE`,[id]);
}
async function requireCurrentEditBase(tx:Db,draft:any,tenant:string) {
  if(!draft.edit_base_release_id)return;
  const {rows}=await tx.query(`SELECT 1 FROM flow f JOIN flow_release rel ON rel.id=f.active_release_id
    JOIN review r ON r.id=rel.review_id WHERE f.id=$1 AND rel.id=$2 AND f.epoch=$3
    AND NOT f.disabled AND rel.withdrawn_at IS NULL AND r.tenant_key=$4`,
    [draft.flow_id,draft.edit_base_release_id,draft.edit_base_epoch,tenant]);
  expect(rows.length,409,'当前发布版本已变化或已禁用，请从当前发布版本重新进入编辑');
}
export async function saveDraft(db:Db,id:string,body:any,actor:string,tenant:string) {
  expect(Number.isInteger(body.revision) && body.graph && typeof body.graph==='object' && !Array.isArray(body.graph),422,'需要 revision 和 graph');
  return db.tx(async tx=>{
    await requireRole(tx,tenant,actor,['editor','admin']);
    await lockParentFlow(tx,'draft',id);
    const d=await one(tx,`SELECT d.*,f.service_links,n.knowledge_id AS "titleKnowledgeId",n.title AS knowledge_title
      FROM draft d JOIN flow f ON f.id=d.flow_id LEFT JOIN flow_knowledge_name n ON n.flow_id=d.flow_id
      WHERE d.id=$1 FOR UPDATE OF d`,[id]);
    expect(d.state==='editing' && d.revision===body.revision,409,'修订号或草稿状态已变化，请重新载入');
    await requireCurrentEditBase(tx,d,tenant);
    const graph=attributeEdits(body.graph,d.graph,actor);
    if(Array.isArray(graph.steps)) expect(graph.steps.every((s:any)=>!s || validAnalyticsOutcome(s)),422,'未自助成功标记仅适用于没有后续排障步骤的明确终点。');
    // Older API clients send only the edited title. A submitted name already
    // present on the snapshot or the knowledge article still counts as inherited.
    const renamed = graph.customTitle===true || (graph.customTitle===undefined &&
      graph.title!==undefined && graph.title!==d.graph.title && graph.title!==d.knowledge_title);
    if(d.graph.customTitle===true || (d.edit_base_release_id && renamed)) {
      graph.customTitle=true;
      graph.title=nonempty(graph.title,'标题').trim();
    } else {
      delete graph.customTitle;
      if(d.titleKnowledgeId)graph.title=d.knowledge_title;
    }
    expect(graph.language===undefined || graph.language==='und' || articleTag(graph.language),422,'请选择有效的文章语种');
    graph.language=articleTag(graph.language ?? d.graph.language) || articleLocale(graph,await readBlocks(tx,d.source_id));
    graph.seriesCodes=normalizeSeriesCodes(graph.seriesCodes??d.graph.seriesCodes);
    if(!d.edit_base_release_id && JSON.stringify(graph.seriesCodes)!==JSON.stringify(d.graph.seriesCodes??[]))
      await tx.query('UPDATE flow SET series_codes=$2 WHERE id=$1',[d.flow_id,JSON.stringify(graph.seriesCodes)]);
    if (Array.isArray(d.graph.steps) && Array.isArray(graph.steps)) {
      const kept=new Set(graph.steps.map((s:any)=>s?.id));
      const removed=new Set(d.graph.steps.map((s:any)=>s?.id).filter((id:string)=>!kept.has(id)));
      for (const step of graph.steps) if (Array.isArray(step?.actions))
        expect(!step.actions.some((a:any)=>a?.target && removed.has(a.target)),422,'请先修改指向被删除步骤的按钮');
      syncToolPurchases(d.graph.steps,graph.steps);
    }
    graph.service=d.service_links;
    delete graph.pathWarnings;
    if(Array.isArray(d.graph.pathWarnings)) refreshDraftPathWarnings(graph,d.graph.pathWarnings);
    const result=await one(tx,'UPDATE draft SET graph=$2,revision=revision+1 WHERE id=$1 RETURNING *',[id,JSON.stringify(graph)]);
    await audit(tx,actor,'save-draft',id,{revision:result.revision});
    return d.titleKnowledgeId && !graph.customTitle ? {...result,titleKnowledgeId:d.titleKnowledgeId} : result;
  });
}
export function requirePlayableGraph(graph:FlowGraph) {
  const problems=preflight(graph,undefined,false,true);
  if (problems.length) throw new HttpError(422,'此版本包含无法展示的流程结构，请在草稿中修正后再发布',problems);
}
type PresentInstructions=(tx:Db,draft:any,tenant:string)=>Promise<FlowGraph>;
async function lockDraftForPublication(tx:Db,id:string,actor:string,tenant:string) {
  await requireRole(tx,tenant,actor,['editor','admin']);
  await lockParentFlow(tx,'draft',id);
  return one(tx,`SELECT d.*,f.epoch,f.service_links,n.title AS knowledge_title FROM draft d JOIN flow f ON f.id=d.flow_id
    ${inheritedTitleJoin('d')} WHERE d.id=$1 FOR UPDATE OF d`,[id]);
}
async function frozenGraph(tx:Db,draft:any,tenant:string,presentInstructions?:PresentInstructions) {
  const instructions=presentInstructions ? await presentInstructions(tx,draft,tenant) : draft.graph;
  const graph={...instructions,title:draft.knowledge_title ?? instructions.title,service:draft.service_links};
  if(articleTag(draft.graph.language))graph.language=draft.graph.language;
  if(draft.graph.seriesCodes!==undefined)graph.seriesCodes=normalizeSeriesCodes(draft.graph.seriesCodes);
  return graph as FlowGraph;
}
export async function publishDirectly(db:Db,id:string,actor:string,tenant:string,revision:unknown,presentInstructions?:PresentInstructions) {
  expect(Number.isInteger(revision),422,'请提供要发布的草稿修订号');
  const result=await db.tx(async tx=>{
    const d=await lockDraftForPublication(tx,id,actor,tenant);
    if(d.state==='published' && d.revision===revision) {
      const {rows}=await tx.query(`SELECT s.id,s.state,s.revision,s.publication_mode AS "publicationMode",r.id AS "releaseId"
        FROM review s JOIN flow_release r ON r.review_id=s.id WHERE s.draft_id=$1 AND s.revision=$2
        AND s.publication_mode='direct' AND s.tenant_key=$3 AND s.submitter=$4`,[id,revision,tenant,actor]);
      if(rows.length)return rows[0];
    }
    expect(d.state==='editing' && d.revision===revision,409,'草稿已变更或冻结，请刷新后再发布');
    await requireCurrentEditBase(tx,d,tenant);
    const graph=await frozenGraph(tx,d,tenant,presentInstructions);
    const snapshot=await one(tx,`INSERT INTO review
      (id,draft_id,flow_id,revision,source_id,graph,reviewers,submitter,expected_epoch,tenant_key,publication_mode,state)
      VALUES($1,$2,$3,$4,$5,$6,'[]',$7,$8,$9,'direct','published') RETURNING *`,
      [randomUUID(),id,d.flow_id,d.revision,d.source_id,JSON.stringify(graph),actor,d.epoch,tenant]);
    await tx.query('UPDATE draft SET graph=$2 WHERE id=$1',[id,JSON.stringify(graph)]);
    const release=await activateSnapshot(tx,snapshot);
    return {id:snapshot.id,state:'published',revision:d.revision,publicationMode:'direct',releaseId:release.id};
  });
  releaseEvents.emit('published',db);
  return result;
}
export function submitConfiguredReview(db:Db,draftId:string,actor:string,tenant:string,revision:unknown,
  presentInstructions?:Parameters<typeof submit>[5],legacyReviewers?:unknown) {
  return db.tx(async tx=>{
    const rule=await readApprovalSettings(tx,tenant);
    if (!rule.reviewers.length && legacyReviewers !== undefined) {
      return submit(tx,draftId,actor,{revision,reviewers:legacyReviewers},tenant,presentInstructions);
    }
    expect(rule.reviewers.length,409,'请先在系统设置的审批流程中配置审批人。');
    const reviewers=rule.reviewers.map(person=>person.id);
    const reviewerNames=Object.fromEntries(rule.reviewers.map(person=>[person.id,person.name]));
    return submit(tx,draftId,actor,{revision,reviewers},tenant,presentInstructions,{mode:rule.mode,reviewerNames});
  });
}
export async function submit(db:Db,id:string,actor:string,body:any,tenant:string,
  presentInstructions?:PresentInstructions,
  rule?:{mode:'any'|'all';reviewerNames:Record<string,string>}) {
  expect(Array.isArray(body.reviewers) && body.reviewers.length>0 && body.reviewers.length<=50,422,'请选择审核人');
  const reviewers=[...new Set<string>(body.reviewers.map((v:any)=>nonempty(v,'reviewer')))];
  return db.tx(async tx=>{
    const d=await lockDraftForPublication(tx,id,actor,tenant);
    if (d.state!=='editing' && d.revision===body.revision) {
      const prior=await tx.query("SELECT id,state,revision FROM review WHERE draft_id=$1 AND revision=$2 AND submitter=$3 AND tenant_key=$4 AND publication_mode='review'",[id,d.revision,actor,tenant]);
      if(prior.rows.length)return prior.rows[0];
    }
    expect(d.state==='editing' && d.revision===body.revision,409,'草稿已变更或冻结');
    await requireCurrentEditBase(tx,d,tenant);
    const graph=await frozenGraph(tx,d,tenant,presentInstructions);
    for (const reviewer of reviewers) {
      const {rows}=await tx.query("SELECT open_id FROM auth_members WHERE tenant_key=$1 AND open_id=$2 AND active AND roles && ARRAY['reviewer','admin']::text[] FOR SHARE",[tenant,reviewer]);
      expect(rows.length,422,'有审核人未获得本组织有效授权');
    }
    const rid=randomUUID();
    await tx.query('INSERT INTO review(id,draft_id,flow_id,revision,source_id,graph,reviewers,submitter,expected_epoch,policy,reviewer_names,tenant_key,publish_on_approval) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)',
      [rid,id,d.flow_id,d.revision,d.source_id,JSON.stringify(graph),JSON.stringify(reviewers),actor,d.epoch,rule?.mode??'any',JSON.stringify(rule?.reviewerNames??{}),tenant,Boolean(rule)]);
    await tx.query("UPDATE draft SET state='review',graph=$2 WHERE id=$1",[id,JSON.stringify(graph)]);
    for (const recipient of reviewers) await enqueue(tx,'notify',rid+'/'+recipient,{reviewId:rid,tenant,recipient,title:graph.title,revision:d.revision,submitter:actor});
    await audit(tx,actor,'submit',rid,{revision:d.revision});
    return {id:rid,state:'pending',revision:d.revision};
  });
}
export async function decide(db:Db,id:string,actor:string,body:any,tenant:string,cancel=false) {
  const decision=cancel?'cancelled':body.decision;
  expect(['approved','returned','cancelled'].includes(decision) && (cancel || decision!=='cancelled'),422,'无效审核决定');
  const optionalReason=decision==='approved' && (body.reason==null || body.reason==='');
  const reason=optionalReason?null:nonempty(body.reason,'reason',4000);
  let published=false;
  const outcome=await db.tx(async tx=>{
    await lockParentFlow(tx,'review',id);
    const r=await one(tx,'SELECT * FROM review WHERE id=$1 FOR UPDATE',[id]);
    expect(r.tenant_key===tenant,403,'审核单所属企业不匹配');
    await requireRole(tx,tenant,actor,cancel?['admin']:['reviewer','admin']);
    expect(cancel || r.reviewers.includes(actor),403,'仅本次指定审核人可决定');
    expect(r.revision===body.revision,409,'送审版本不匹配');
    const notes=body.comments ?? [];
    expect(Array.isArray(notes) && notes.length<=128 && (!notes.length || decision==='returned'),422,'仅退回时可提交步骤意见');
    const ids=new Set(Array.isArray(r.graph.steps) ? r.graph.steps.map((s:any)=>s?.id) : []);
    const comments=notes.map((n:any)=>{
      expect(n && ids.has(n.stepId),422,'退回意见引用了未知步骤');
      return {stepId:n.stepId,text:nonempty(n.text,'comment',2000)};
    });
    const result={state:r.state,decidedBy:r.decided_by,decidedAt:r.decided_at,reason:r.reason,comments:r.comments,policy:r.policy,votes:r.votes,voteReasons:r.vote_reasons,reviewerNames:r.reviewer_names};
    const priorVote=r.votes[actor];
    if(decision==='approved' && priorVote==='approved') {
      expect(reason==null || r.vote_reasons[actor]===reason,409,'已通过的审批意见不能修改');
      return result;
    }
    if (r.state!=='pending') {
      if (r.decided_by===actor && (r.state===decision || (r.state==='published' && decision==='approved')) && reason===r.reason && digest(comments)===digest(r.comments)) return result;
      throw new HttpError(409,'审核已有结果',result);
    }
    if (!cancel) {
      expect(!priorVote,409,'你已提交本次审批意见');
      const votes={...r.votes,[actor]:decision};
      const voteReasons=reason==null?r.vote_reasons:{...r.vote_reasons,[actor]:reason};
      await tx.query('UPDATE review SET votes=$2,vote_reasons=$3 WHERE id=$1',[id,JSON.stringify(votes),JSON.stringify(voteReasons)]);
      if (decision==='approved' && r.policy==='all' && r.reviewers.some((reviewer:string)=>votes[reviewer]!=='approved')) {
        await audit(tx,actor,'review-vote',id,{revision:r.revision,decision,reason});
        return {...result,votes,voteReasons};
      }
    }
    if (decision==='approved' && !r.publish_on_approval) requirePlayableGraph(r.graph);
    await tx.query('UPDATE review SET state=$1,reason=$2,decided_by=$3,decided_at=now(),comments=$5 WHERE id=$4',[decision,reason,actor,id,JSON.stringify(comments)]);
    if (decision==='approved') {
      await tx.query("UPDATE draft SET state='approved' WHERE id=$1",[r.draft_id]);
      if(!r.publish_on_approval)await enqueue(tx,'publish',id,{reviewId:id});
    } else {
      await tx.query("UPDATE draft SET state='editing',graph=$2,revision=revision+1 WHERE id=$1",[r.draft_id,JSON.stringify(r.graph)]);
      if (!cancel && !r.submitter.startsWith('pwd_')) await enqueue(tx,'notify',id+'/return',{reviewId:id,tenant,recipient:r.submitter,returned:true,title:r.graph.title,revision:r.revision,submitter:r.submitter});
    }
    await audit(tx,actor,decision,id,{revision:r.revision,reason});
    if(decision==='approved' && r.publish_on_approval) {
      await publishSnapshot(tx,id);
      published=true;
    }
    return one(tx,'SELECT state,decided_by AS "decidedBy",decided_at AS "decidedAt",reason,comments,policy,votes,vote_reasons AS "voteReasons",reviewer_names AS "reviewerNames" FROM review WHERE id=$1',[id]);
  });
  if(published)releaseEvents.emit('published',db);
  return outcome;
}
function digest(value:unknown) {
  const canonical=JSON.stringify(value,(_k,v)=> v && typeof v==='object' && !Array.isArray(v)
    ? Object.fromEntries(Object.keys(v).sort().map(k=>[k,v[k]])) : v);
  return createHash('sha256').update(canonical).digest('hex');
}
export {digest as snapshotDigest};
/** Older reviews did not store a language tag. Apply the same source-based
 * interpretation for preview and publication without changing the frozen review. */
export async function reviewArticleGraph(db:Db,graph:FlowGraph,sourceId:string) {
  if(articleTag(graph.language))return graph;
  const {rows}=await db.query("SELECT blocks FROM knowledge_imports WHERE id=$1 AND state='ready'",[sourceId]);
  return {...graph,language:articleLocale({...graph,language:undefined},rows[0]?.blocks)};
}
async function publishSnapshot(tx:Db,id:string) {
    const r=await one(tx,'SELECT * FROM review WHERE id=$1 FOR UPDATE',[id]);
    if (r.state==='published') return one(tx,'SELECT id FROM flow_release WHERE review_id=$1',[id]);
    expect(r.state==='approved' && r.publication_mode==='review',409,'此审核版本不可发布');
    return activateSnapshot(tx,r);
}
async function activateSnapshot(tx:Db,r:any) {
    const id=r.id;
    requirePlayableGraph(r.graph);
    const article=await reviewArticleGraph(tx,r.graph,r.source_id);
    const summary=publicSummary(article);
    const graph=engineerView(article);
    const flow=await one(tx,`SELECT f.*,d.edit_base_release_id FROM flow f JOIN draft d ON d.flow_id=f.id
      WHERE f.id=$1 AND d.id=$2 FOR UPDATE OF f`,[r.flow_id,r.draft_id]);
    const direct=r.publication_mode==='direct';
    expect(!(direct || flow.edit_base_release_id) || !flow.disabled,409,'此排障流已禁用，请先在资料库中启用后再发布');
    expect(flow.epoch===r.expected_epoch,409,direct?'活动版本已变化，请刷新后再发布':'活动版本已变化，需要重新送审');
    const rid=randomUUID();
    await tx.query('INSERT INTO flow_release(id,flow_id,review_id,previous_id,summary,graph,summary_hash,graph_hash,direct_link) VALUES($1,$2,$3,$4,$5,$6,$7,$8,true)',
      [rid,flow.id,id,flow.active_release_id,JSON.stringify(summary),JSON.stringify(graph),digest(summary),digest(graph)]);
    const stored=await one(tx,'SELECT summary,graph,graph_hash,summary_hash FROM flow_release WHERE id=$1',[rid]);
    expect(digest(stored.graph)===stored.graph_hash && digest(stored.summary)===stored.summary_hash,503,'发布快照回读校验失败');
    await tx.query(`UPDATE flow SET active_release_id=$2,epoch=epoch+1,
      series_codes=COALESCE($3::jsonb,series_codes) WHERE id=$1`,
      [flow.id,rid,flow.edit_base_release_id ? JSON.stringify(summary.seriesCodes??[]) : null]);
    await tx.query("UPDATE review SET state='published' WHERE id=$1",[id]);
    await tx.query("UPDATE draft SET state='published' WHERE id=$1",[r.draft_id]);
    await audit(tx,direct?r.submitter:'worker','publish',rid,{reviewId:id,previous:flow.active_release_id,publicationMode:r.publication_mode});
    return {id:rid};
}
export async function publish(db:Db,id:string) {
  const release=await db.tx(async tx=>{
    await lockParentFlow(tx,'review',id);
    return publishSnapshot(tx,id);
  });
  releaseEvents.emit('published',db);
  return release;
}
export async function changeRelease(db:Db,actor:string,flowId:string,action:'withdraw'|'rollback'|'offline',body:any,tenant:string) {
  nonempty(body.reason,'reason',2000);
  return db.tx(async tx=>{
    const flow=await one(tx,'SELECT * FROM flow WHERE id=$1 FOR UPDATE',[flowId]);
    await requireRole(tx,tenant,actor,['admin']);
    expect(body.expectedActiveId===flow.active_release_id && body.epoch===flow.epoch,409,'活动版本已改变');
    let next:string|null=flow.active_release_id;
    if (action==='withdraw') {
      const target=await one(tx,'SELECT * FROM flow_release WHERE id=$1 AND flow_id=$2 FOR UPDATE',[nonempty(body.releaseId,'releaseId'),flowId]);
      expect(!target.withdrawn_at,409,'版本已撤回');
      await tx.query('UPDATE flow_release SET withdrawn_at=now(),withdrawn_by=$2,reason=$3 WHERE id=$1',[target.id,actor,body.reason]);
      await enqueue(tx,'purge',target.id,{releaseId:target.id,slug:flow.slug});
      if (target.id===next) next=body.fallbackId ?? null;
      else expect(!body.fallbackId,422,'撤回历史版本时不能切换活动指针');
    } else next=action==='offline'?null:nonempty(body.releaseId,'releaseId');
    if (next!==null) {
      const candidate=await one(tx,'SELECT withdrawn_at FROM flow_release WHERE id=$1 AND flow_id=$2 FOR SHARE',[next,flowId]);
      expect(!candidate.withdrawn_at,409,'目标版本已撤回');
    }
    // Revoking an unrelated historical snapshot must not invalidate a pending publish based on the current pointer.
    const pointerChanged=action!=='withdraw' || body.releaseId===flow.active_release_id;
    if (pointerChanged) await tx.query('UPDATE flow SET active_release_id=$2,epoch=epoch+1 WHERE id=$1',[flowId,next]);
    await audit(tx,actor,action,flowId,{releaseId:body.releaseId,previous:flow.active_release_id,next,reason:body.reason});
    return {activeReleaseId:next,epoch:flow.epoch+(pointerChanged?1:0)};
  });
}
export async function readable(db:Db,id:string,lock=false) {
  if(lock)await one(db,'SELECT id FROM flow WHERE id=(SELECT flow_id FROM flow_release WHERE id=$1) FOR SHARE',[id]);
  const {knowledge_title,...r}=await one(db,`SELECT r.*,f.service_links,n.title AS knowledge_title
    FROM flow_release r JOIN flow f ON f.id=r.flow_id ${inheritedTitleJoin('r')}
    WHERE r.id=$1 AND NOT f.disabled`,[id]);
  if (r.withdrawn_at) throw new HttpError(410,'此版本已撤回，请停止自助排障并联系售后',{service:r.service_links});
  if(knowledge_title!=null) {
    r.graph={...r.graph,title:knowledge_title};
    r.summary={...r.summary,title:knowledge_title};
  }
  return r;
}
export async function resolveGraph(db:Db,graph:FlowGraph,answers:unknown) {
  return resolveStepWithMedia(graph,answers,refs=>ownerMediaIds(db,refs));
}

