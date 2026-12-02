import type {IncomingMessage,ServerResponse} from 'node:http';
import type {createAdminIdentity} from './admin-identity.ts';
import {readApprovalSettings} from './admin-approval-settings.ts';
import {presentDraftInstructions} from './admin-rebuild.ts';
import {inheritedTitleJoin} from './flow-title.ts';
import {one,changeRelease,releaseEvents} from './flows.ts';
import {preflight,type Issue} from './graph.ts';
import {serviceHref} from '../admin/service-links.js';
import {expect} from './errors.ts';
import type {Db} from './db.ts';
import {workspaceEntryForTenant as ownedEntry} from './admin-library.ts';

type Identity=Pick<Awaited<ReturnType<typeof createAdminIdentity>>,'authorize'|'settings'>;
type ReadBody=(req:IncomingMessage,limit:number)=>Promise<Record<string,unknown>>;
const scope=`EXISTS(SELECT FROM draft d JOIN local_admin_library_entries g ON g.draft_id=d.id
  WHERE d.flow_id=f.id AND ${ownedEntry})`;
const orderedReleases=`SELECT rel.id,r.id AS "reviewId",r.draft_id AS "draftId",rel.created_at AS "createdAt",
  rel.withdrawn_at AS "withdrawnAt",r.publication_mode AS "publicationMode",
  COALESCE(a.username,r.reviewer_names->>r.submitter,CASE WHEN r.submitter LIKE 'ou_%' THEN NULL ELSE r.submitter END) AS "submittedBy",
  rel.summary->'seriesCodes' AS "seriesCodes",
  row_number() OVER(ORDER BY rel.created_at,rel.id)::integer AS version
  FROM flow_release rel JOIN review r ON r.id=rel.review_id
  LEFT JOIN admin_password_accounts a ON a.id=r.submitter
  WHERE rel.flow_id=$1 AND r.tenant_key=$2`;

function groupIssue(i:Issue) {
  if(['body_layout','media','supplement'].includes(i.code))return 'media';
  if(['service','ticket_url','store_url','purchase'].includes(i.code))return 'service';
  if(['action','duplicate_action','outlet','target','when','facts'].includes(i.code))return 'actions';
  return 'structure';
}

async function publicationCheck(tx:Db,id:string,tenant:string,connected:boolean) {
  const d=await one(tx,`SELECT d.*,f.service_links,f.active_release_id,f.disabled,f.epoch,n.title AS knowledge_title
    FROM draft d JOIN flow f ON f.id=d.flow_id ${inheritedTitleJoin('d')}
    WHERE d.id=$1 AND EXISTS(SELECT FROM local_admin_library_entries g WHERE g.draft_id=d.id AND ${ownedEntry})
    FOR SHARE OF f,d`,[id,tenant]);
  const graph={...await presentDraftInstructions(tx,d,tenant),service:d.service_links};
  graph.title=d.knowledge_title??graph.title;
  const issues=preflight(graph,undefined,false,true);
  const active=d.active_release_id && (await tx.query(`SELECT version FROM (${orderedReleases}) rows WHERE id=$3`,[d.flow_id,tenant,d.active_release_id])).rows[0];
  const rule=connected?await readApprovalSettings(tx,tenant):undefined;
  const outdated=Boolean(d.edit_base_release_id && (d.edit_base_release_id!==d.active_release_id || d.edit_base_epoch!==d.epoch));
  const block=d.disabled?'此流程已禁用，请先在资料库启用。':outdated?'线上版本已变更，请从当前发布版本创建更新草稿。':d.state!=='editing'?'此修订已冻结。':'';
  const checks=[
    {id:'structure',label:'流程入口与步骤',note:'核对入口、步骤标识和显示字段。'},
    {id:'actions',label:'按钮与跳转目标',note:'核对按钮类型及配置的跳转目标。'},
    {id:'media',label:'素材引用与布局',note:'核对素材引用格式及正文布局。'},
    {id:'service',label:'服务入口配置',note:['ticket','store','purchase'].map((key,i)=>['工单','门店','配件'][i]+' '+(serviceHref(graph.service?.[key])?'已配置':'未配置')).join('　')+'（默认地址）'}
  ].map(row=>{
    const matches=issues.filter(issue=>groupIssue(issue)===row.id);
    return {...row,status:matches.length?'需修改':issues.length?'待复核':row.id==='service'?'已核对':'通过',
      issues:matches.map(issue=>[issue.stepId,issue.message].filter(Boolean).join(' · '))};
  });
  return {revision:d.revision,activeVersion:active?.version??null,block,checks,playable:!issues.length,
    approval:{connected,available:Boolean(rule?.reviewers.length),mode:rule?.mode,names:rule?.reviewers.map(r=>r.name)??[]}};
}

async function history(tx:Db,id:string,tenant:string) {
  const flow=await one(tx,`SELECT f.active_release_id AS "activeReleaseId",f.disabled,f.epoch,
    COALESCE((SELECT COALESCE(n.title,r.graph->>'title') FROM flow_release rel JOIN review r ON r.id=rel.review_id
      ${inheritedTitleJoin('r')} WHERE rel.id=f.active_release_id AND r.tenant_key=$2),
    (SELECT COALESCE(n.title,d.graph->>'title','') FROM draft d JOIN local_admin_library_entries g ON g.draft_id=d.id
     ${inheritedTitleJoin('d')} WHERE d.flow_id=f.id AND ${ownedEntry} ORDER BY g.updated_at DESC NULLS LAST,d.id DESC LIMIT 1)) AS title
    FROM flow f WHERE f.id=$1 AND ${scope} FOR SHARE OF f`,[id,tenant]);
  const {rows:items}=await tx.query(orderedReleases+' ORDER BY version DESC',[id,tenant]);
  return {...flow,items};
}

export async function handleAdminPublication(db:Db,identity:Identity,req:IncomingMessage,res:ServerResponse,
  path:string,readBody:ReadBody):Promise<boolean> {
  const check=/^\/admin\/api\/drafts\/([a-f\d-]{36})\/publication-check$/.exec(path);
  const flow=/^\/admin\/api\/flows\/([a-f\d-]{36})\/(releases|rollback)$/.exec(path);
  if(!check && !flow)return false;
  const write=flow?.[2]==='rollback';
  expect(req.method===(write?'POST':'GET'),405,'请求方法错误');
  const actor=await identity.authorize(req,write?['admin']:['admin','editor'],write);
  let result;
  if(check){
    const settings=identity.settings();
    result=await db.tx(tx=>publicationCheck(tx,check[1],actor.tenant,settings.mode==='feishu' && settings.tenantKey===actor.tenant));
  } else if(flow && write){
    const body=await readBody(req,16384);
    expect(typeof body.releaseId==='string' && /^[a-f\d-]{36}$/.test(body.releaseId),422,'请选择要回滚的版本');
    expect(typeof body.reason==='string' && body.reason.trim().length>0 && body.reason.length<=2000,422,'请填写回滚原因（最多 2000 字）');
    result=await db.tx(async tx=>{
      const locked=await one(tx,`SELECT f.disabled,f.epoch,f.active_release_id FROM flow f WHERE f.id=$1 AND ${scope} FOR UPDATE OF f`,[flow[1],actor.tenant]);
      expect(body.expectedActiveId===locked.active_release_id && body.epoch===locked.epoch,409,'当前活动版本已变更，请重新核对版本记录');
      expect(body.releaseId!==locked.active_release_id,409,'请选择当前活动版本以外的已发布版本');
      await one(tx,`SELECT rel.id FROM flow_release rel JOIN review r ON rel.review_id=r.id
        WHERE rel.id=$1 AND rel.flow_id=$2 AND r.tenant_key=$3 AND rel.withdrawn_at IS NULL`,[body.releaseId,flow[1],actor.tenant]);
      return changeRelease(tx,actor.id,flow[1],'rollback',body,actor.tenant);
    });
    releaseEvents.emit('published',db);
  } else if(flow)result=await db.tx(tx=>history(tx,flow[1],actor.tenant));
  res.writeHead(200,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'}).end(JSON.stringify(result));
  return true;
}
