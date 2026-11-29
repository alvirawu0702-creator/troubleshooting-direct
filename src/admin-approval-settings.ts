import {requireRole} from './auth.ts';
import type {Db} from './db.ts';
import {expect} from './errors.ts';

type Actor={tenant:string; id:string};
export type ApprovalPerson={id:string;name:string};
export type ApprovalSettings={mode:'any'|'all';reviewers:ApprovalPerson[];version:number};

export async function readApprovalSettings(db:Db,tenant:string):Promise<ApprovalSettings> {
  const {rows}=await db.query<ApprovalSettings>(
    'SELECT mode,reviewers,version FROM admin_approval_settings WHERE tenant_key=$1',[tenant]);
  return rows[0] ?? {mode:'any',reviewers:[],version:0};
}

// Only the directory response supplies candidate names and IDs. The browser submits IDs.
export async function rememberApprovalCandidates(db:Db,actor:Actor,people:ApprovalPerson[]) {
  await db.tx(async tx=>{
    await requireRole(tx,actor.tenant,actor.id,['admin']);
    await tx.query('DELETE FROM admin_approval_candidates WHERE expires_at<=now()');
    await tx.query(`INSERT INTO admin_approval_candidates(tenant_key,admin_id,open_id,name,expires_at)
      SELECT $1,$2,id,name,now()+interval '1 hour'
      FROM jsonb_to_recordset($3::jsonb) AS candidates(id text,name text)
      ON CONFLICT (tenant_key,admin_id,open_id) DO UPDATE SET name=excluded.name,expires_at=excluded.expires_at`,
    [actor.tenant,actor.id,JSON.stringify(people)]);
  });
}

export async function saveApprovalSettings(db:Db,actor:Actor,body:Record<string,unknown>) {
  const {mode,reviewers,expectedVersion}=body;
  expect(actor.tenant!=='local_authoring',409,'请先连接飞书并使用企业管理员账号登录');
  expect(mode==='any' || mode==='all',422,'请选择审批方式');
  expect(Array.isArray(reviewers) && reviewers.length>=1 && reviewers.length<=50 &&
    reviewers.every(id=>typeof id==='string' && /^ou_[A-Za-z0-9_-]{1,128}$/.test(id)) &&
    new Set(reviewers).size===reviewers.length,422,'请选择 1 至 50 位不同的组织审批人');
  expect(Number.isSafeInteger(expectedVersion),422,'请载入最新的审批设置');
  return db.tx(async tx=>{
    // Share the member lock with setMember, including when two new admins save simultaneously.
    await tx.query('SELECT pg_advisory_xact_lock(hashtext($1))',['admin-members/'+actor.tenant]);
    await requireRole(tx,actor.tenant,actor.id,['admin']);
    const previous=await readApprovalSettings(tx,actor.tenant);
    expect(expectedVersion===previous.version,409,'审批设置已被其他管理员修改，请重新载入');
    const {rows}=await tx.query<ApprovalPerson>(`SELECT open_id AS id,name FROM admin_approval_candidates
      WHERE tenant_key=$1 AND admin_id=$2 AND open_id=ANY($3::text[]) AND expires_at>now()`,
    [actor.tenant,actor.id,reviewers]);
    const names=new Map([...previous.reviewers,...rows].map(person=>[person.id,person.name]));
    const selected=reviewers.map(id=>{
      const name=names.get(id);
      expect(name,422,'所选审批人未通过组织验证或搜索结果已过期，请重新搜索并选择');
      return {id,name};
    });
    const granted=await tx.query(`INSERT INTO auth_members(tenant_key,open_id,roles)
      SELECT $1,id,ARRAY['member','reviewer'] FROM unnest($2::text[]) AS selected(id)
      ON CONFLICT (tenant_key,open_id) DO UPDATE SET roles=CASE
        WHEN auth_members.roles && ARRAY['reviewer','admin'] THEN auth_members.roles
        ELSE array_append(auth_members.roles,'reviewer') END
      WHERE auth_members.active RETURNING open_id`,[actor.tenant,reviewers]);
    expect(granted.rows.length===selected.length,422,'所选审批人中有已停用的成员，请调整人员后保存');
    const version=previous.version+1;
    await tx.query(`INSERT INTO admin_approval_settings(tenant_key,mode,reviewers,version) VALUES($1,$2,$3,$4)
      ON CONFLICT(tenant_key) DO UPDATE SET mode=excluded.mode,reviewers=excluded.reviewers,version=excluded.version`,
    [actor.tenant,mode,JSON.stringify(selected),version]);
    await tx.query(`INSERT INTO audit(actor,action,resource,info) VALUES($1,'approval.configure',$2,$3)`,
      [actor.id,actor.tenant,JSON.stringify({mode,reviewers,version})]);
    return {mode,reviewers:selected,version};
  });
}
