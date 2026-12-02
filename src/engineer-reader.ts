import type {Db} from './db.ts';
import {requireRole,type Principal} from './auth.ts';
import {audit,one} from './flows.ts';
import {expect,HttpError} from './errors.ts';
import {engineerView,type FlowGraph} from './graph.ts';
import {inheritedTitleJoin} from './flow-title.ts';
import {readMedia} from './media.ts';

const slugPattern=/^[a-z0-9][a-z0-9-]{0,79}$/;
const versionPattern=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

export function engineerReturnPath(raw:string|null) {
  expect(raw && raw.length<1800 && raw.startsWith('/compact/?'),422,'登录返回目标无效');
  const url=new URL(raw,'https://reader.invalid');
  const slug=url.searchParams.get('slug') || '', release=url.searchParams.get('releaseId') || '';
  expect(url.pathname==='/compact/' && slugPattern.test(slug) && versionPattern.test(release),422,'缺少有效的文章与版本');
  const query=new URLSearchParams({slug,releaseId:release});
  const lang=url.searchParams.get('lang'),series=url.searchParams.get('series'),traffic=url.searchParams.get('traffic');
  if(lang==='zh' || lang==='en')query.set('lang',lang);
  if(series && /^[a-z\d_-]{1,64}$/i.test(series))query.set('series',series);
  if(traffic && ['review','preview','test','internal'].includes(traffic))query.set('traffic',traffic);
  return '/compact/?'+query;
}

function checkStoreId(value:unknown):asserts value is string {
  expect(typeof value==='string' && /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(value) &&
    value!=='unassigned',422,'请输入试点门店编码');
}

export async function setEngineerStore(db:Db,tenant:string,actor:string,storeId:unknown,enabled:unknown) {
  checkStoreId(storeId);
  expect(typeof enabled==='boolean',422,'请指定门店试点状态');
  return db.tx(async tx=>{
    await requireRole(tx,tenant,actor,['admin']);
    await tx.query(`INSERT INTO engineer_reader_stores VALUES ($1,$2,$3)
      ON CONFLICT (tenant_key,store_id) DO UPDATE SET enabled=excluded.enabled`,[tenant,storeId,enabled]);
    await audit(tx,actor,'engineer.store',storeId,{tenant,enabled});
    return {storeId,enabled};
  });
}

export async function setEngineerGrant(db:Db,tenant:string,actor:string,id:string,enabled:unknown,storeId:unknown) {
  expect(typeof id==='string' && /^ou_[a-z\d_-]{1,128}$/i.test(id) && typeof enabled==='boolean',422,'需要有效成员及授权状态');
  return db.tx(async tx=>{
    await requireRole(tx,tenant,actor,['admin']);
    await tx.query('INSERT INTO auth_members(tenant_key,open_id) VALUES ($1,$2) ON CONFLICT DO NOTHING',[tenant,id]);
    const {active}=await one(tx,'SELECT active FROM auth_members WHERE tenant_key=$1 AND open_id=$2 FOR UPDATE',[tenant,id]);
    if(enabled) {
      expect(active,409,'请先启用该成员');
      checkStoreId(storeId);
      const created=await tx.query('INSERT INTO engineer_reader_stores VALUES ($1,$2,true) ON CONFLICT DO NOTHING RETURNING store_id',[tenant,storeId]);
      if(created.rows.length)await audit(tx,actor,'engineer.store',storeId,{tenant,enabled:true});
      await tx.query(`INSERT INTO engineer_reader_grants(tenant_key,open_id,store_id) VALUES ($1,$2,$3)
        ON CONFLICT (tenant_key,open_id) DO UPDATE SET store_id=excluded.store_id`,[tenant,id,storeId]);
    } else {
      await tx.query('DELETE FROM engineer_reader_grants WHERE tenant_key=$1 AND open_id=$2',[tenant,id]);
      await tx.query("DELETE FROM auth_sessions WHERE tenant_key=$1 AND open_id=$2 AND audience='engineer'",[tenant,id]);
    }
    await audit(tx,actor,'engineer.grant',id,{tenant,enabled,...(enabled && {storeId})});
    return {id,enabled,...(enabled && {storeId})};
  });
}

type ReadRequest={slug?:string;releaseId?:string;asset?:string};
// Existing pinned releases survive ordinary updates and unlisting. Disable or withdrawal
// takes effect on every graph and media read, independently of the site publisher queue.
export function readEngineerResource(db:Db,tenant:string,actor:Principal,input:ReadRequest) {
  return db.tx(async tx=>{
    // Lock in the same order as a grant change. A returning browser must still hold
    // that particular session, even if a logout raced the remote identity check.
    const member=await tx.query('SELECT 1 FROM auth_members WHERE tenant_key=$1 AND open_id=$2 AND active FOR SHARE',[tenant,actor.id]);
    expect(member.rows.length,403,'成员权限已停用');
    const grant=await tx.query(`SELECT 1 FROM engineer_reader_grants g JOIN engineer_reader_stores s USING (tenant_key,store_id)
      WHERE g.tenant_key=$1 AND g.open_id=$2 AND s.enabled FOR SHARE OF g,s`,[tenant,actor.id]);
    expect(grant.rows.length,403,'此账号尚未获门店工程师试点授权');
    const session=await tx.query(`SELECT 1 FROM auth_sessions WHERE tenant_key=$1 AND open_id=$2
      AND audience='engineer' AND csrf=$3 AND expires_at>now() FOR SHARE`,[tenant,actor.id,actor.csrf]);
    expect(session.rows.length,401,'会话已过期');
    if(input.releaseId!==undefined)expect(versionPattern.test(input.releaseId),404,'版本不存在');
    if(input.slug!==undefined)expect(slugPattern.test(input.slug),404,'文章不存在');
    const flow=await one(tx,`SELECT id,slug,active_release_id FROM flow WHERE NOT disabled AND
      (CASE WHEN $1::text IS NULL THEN id=(SELECT flow_id FROM flow_release WHERE id=$2) ELSE slug=$1 END) FOR SHARE`,
      [input.slug??null,input.releaseId??null]);
    const r=await one(tx,`SELECT r.id,r.graph,r.withdrawn_at,n.title FROM flow_release r
      JOIN review v ON v.id=r.review_id AND v.flow_id=r.flow_id ${inheritedTitleJoin('r')}
      WHERE r.id=$1 AND r.flow_id=$2 AND v.tenant_key=$3 AND v.state='published' AND
      (r.direct_link OR jsonb_array_length(COALESCE(r.summary->'seriesCodes','[]'::jsonb))>0) FOR SHARE OF r`,
      [input.releaseId??flow.active_release_id,flow.id,tenant]);
    if(r.withdrawn_at)throw new HttpError(410,'此发布版本已撤回');
    const graph=r.graph as FlowGraph;
    if(input.asset!==undefined) {
      expect(graph.steps.some(s=>s.media?.some(m=>m.assetId===input.asset)),404,'此发布版本未引用该素材');
      return {media:await readMedia(tx,input.asset,false)};
    }
    return {view:{flowId:flow.id as string,slug:flow.slug as string,releaseId:r.id as string,
      graph:engineerView(r.title==null?graph:{...graph,title:r.title},false)}};
  });
}
