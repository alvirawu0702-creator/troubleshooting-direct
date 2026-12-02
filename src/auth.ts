import { createCipheriv, createDecipheriv, createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { expect, HttpError } from './errors.ts';

import type { Db } from './db.ts';
export type AuthConfig = {appId:string; appSecret:string; tenantKey:string; origin:string; redirectUri:string; adminConsole?:boolean; engineerReader?:boolean};
export type Principal = {id:string; roles:string[]; csrf:string; displayName?:string};
/** Recheck a local grant immediately before a mutation. Holding this row lock until commit
 * makes the write and its outbox/audit records atomic with respect to local revocations. */
export async function requireRole(tx:Db,tenant:string,actor:string,roles:string[]) {
  if(actor.startsWith('pwd_')) {
    const {rows}=await tx.query(`SELECT id FROM admin_password_accounts WHERE id=$1 AND active AND role=ANY($2::text[])
      AND $3=COALESCE((SELECT tenant_key FROM admin_workspace_identity WHERE singleton),'local_authoring') FOR SHARE`,[actor,roles,tenant]);
    if(!rows.length)throw new HttpError(403,'账号已停用或当前角色无权执行此操作');
    return;
  }
  const {rows}=await tx.query(`SELECT open_id FROM auth_members WHERE tenant_key=$1
    AND open_id=$2 AND active AND roles && $3::text[] FOR SHARE`,[tenant,actor,roles]);
  if (!rows.length) throw new HttpError(403,'成员已停用或当前角色无权执行此操作');
}
const roleNames = ['admin','editor','reviewer','member'];
type BindingFailure='tenant'|'admin'|'session'|'disabled'|'identity';
export class FeishuBindingError extends HttpError {
  causeCode: BindingFailure;
  constructor(causeCode:BindingFailure,message:string) {
    super(403,message);
    this.causeCode=causeCode;
  }
}
const nonce = () => randomBytes(32).toString('base64url');
const digest = (s:string) => createHash('sha256').update(s).digest('hex');

function cookieValue(header:unknown,key:string) {
  if (typeof header !== 'string') return '';
  const field = header.split(';').map(v=>v.trim()).find(v=>v.startsWith(key+'='));
  const value = field?.slice(key.length+1) ?? '';
  return /^[A-Za-z0-9_-]{43}$/.test(value) ? value : '';
}

function secureEqual(a:string,b:unknown) {
  return typeof b === 'string' && b.length <= 128 && timingSafeEqual(Buffer.from(digest(a),'hex'),Buffer.from(digest(b),'hex'));
}

function tokenKey(secret:string) {
  return createHash('sha256').update('flow/feishu-session/v1\0').update(secret).digest();
}

function seal(token:string,secret:string) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm',tokenKey(secret),iv);
  const data = Buffer.concat([cipher.update(token,'utf8'),cipher.final()]);
  return Buffer.concat([iv,cipher.getAuthTag(),data]).toString('base64url');
}

function unseal(value:string,secret:string) {
  const bytes = Buffer.from(value,'base64url');
  try {
    const decipher = createDecipheriv('aes-256-gcm',tokenKey(secret),bytes.subarray(0,12));
    decipher.setAuthTag(bytes.subarray(12,28));
    return Buffer.concat([decipher.update(bytes.subarray(28)),decipher.final()]).toString('utf8');
  } catch {
    throw new HttpError(401,'会话已失效，请重新登录');
  }
}

export function createAuth(db:Db,cfg:AuthConfig,transport:typeof fetch=fetch) {
  // The loopback editor uses path-scoped development cookies. The reader always uses Secure cookies.
  const local = !cfg.engineerReader && cfg.adminConsole === true && /^http:\/\/127\.0\.0\.1(?::\d+)?$/.test(cfg.origin) &&
    cfg.redirectUri === cfg.origin+'/admin/auth/callback';
  const audience = cfg.engineerReader ? 'engineer' : 'workbench';
  const prefix = cfg.engineerReader ? '__Host-flow-engineer-' : local ? 'flow-admin-'+(new URL(cfg.origin).port || '80')+'-' :
    (cfg.adminConsole ? '__Host-flow-admin-' : '__Host-flow-');
  const SESSION = prefix+'session', LOGIN = prefix+'login';
  const cookie = (key:string,value:string,age:number) => key+'='+value+
    (local ? '; Path=/admin/' : '; Path=/; Secure')+'; HttpOnly; SameSite=Lax; Max-Age='+age;
  function configured() {
    let ok = false;
    try {
      const redirect = new URL(cfg.redirectUri);
      const localEngineer = cfg.engineerReader===true && process.env.NODE_ENV!=='production' &&
        /^http:\/\/127\.0\.0\.1(?::\d+)?$/.test(cfg.origin) &&
        cfg.redirectUri===cfg.origin+'/api/engineer/auth/callback';
      ok = (redirect.protocol === 'https:' || local || localEngineer) && redirect.origin === cfg.origin &&
        !redirect.username && !redirect.password && !redirect.hash && !redirect.search;
    } catch { /* configuration is checked only on auth routes */ }
    if (!ok || !cfg.appId || !cfg.appSecret || !cfg.tenantKey) throw new HttpError(503,'飞书身份服务尚未配置');
  }

  async function provider(path:string,init:RequestInit,directory=false) {
    let response:Response, body:any;
    try {
      response = await transport('https://open.feishu.cn/open-apis/'+path,
        {...init,redirect:'error',signal:AbortSignal.timeout(8000)});
      body = await response.json();
    } catch { throw new HttpError(503,directory?'飞书通讯录暂不可用，请稍后重试':'飞书身份服务暂不可用'); }
    if (response.status===429 || response.status>=500) throw new HttpError(503,directory?'飞书通讯录繁忙，请稍后重试':'飞书身份服务暂不可用');
    if (directory && (!response.ok || body?.code!==0)) {
      if ([401,403].includes(response.status) || [99991663,99991668,99991671,99991672,99991677,99991679].includes(body?.code))
        throw new HttpError(428,'请在飞书开放平台开通并发布“搜索用户”（contact:user:search）用户身份权限，然后重新授权通讯录');
      throw new HttpError(502,'飞书通讯录搜索失败，请重新搜索或检查应用的用户搜索权限');
    }
    if (!response.ok || !body || typeof body!=='object' || body.error || (body.code!=null && body.code!==0))
      throw new HttpError(401,'飞书授权失效，请重新登录');
    return body;
  }

  async function identity(token:string) {
    const {data} = await provider('authen/v1/user_info',{headers:{Authorization:'Bearer '+token}});
    if (!data?.tenant_key || typeof data.open_id!=='string' || !/^ou_[A-Za-z0-9_-]{1,128}$/.test(data.open_id))
      throw new FeishuBindingError('identity','飞书未返回完整的组织与成员身份');
    if (data.tenant_key!==cfg.tenantKey) throw new FeishuBindingError('tenant','登录账号所属企业与配置的 Tenant Key 不一致');
    return {id:data.open_id as string,displayName:typeof data.name==='string' ? data.name.slice(0,200) : undefined};
  }

  async function startLogin(reviewId:string|null=null,directoryAdmin:string|null=null,returnPath:string|null=null) {
    configured();
    const state=nonce(),browser=nonce(),verifier=nonce();
    await db.tx(async tx=>{
      await tx.query('DELETE FROM auth_challenges WHERE expires_at <= now()');
      await tx.query('DELETE FROM auth_sessions WHERE expires_at <= now()');
      await tx.query("INSERT INTO auth_challenges(state_hash,browser_hash,verifier,expires_at,review_id,directory_admin,audience,return_path) VALUES($1,$2,$3,now()+interval '10 minutes',$4,$5,$6,$7)",
        [digest(state),digest(browser),verifier,reviewId,directoryAdmin,audience,returnPath]);
    });
    const url = new URL('https://accounts.feishu.cn/open-apis/authen/v1/authorize');
    url.search = new URLSearchParams({client_id:cfg.appId,response_type:'code',redirect_uri:cfg.redirectUri,state,
      code_challenge:createHash('sha256').update(verifier).digest('base64url'),code_challenge_method:'S256'}).toString();
    if(directoryAdmin) url.searchParams.set('scope','contact:user:search');
    return {url:url.href,setCookie:cookie(LOGIN,browser,600)};
  }

  async function cancelDirectoryLogin(state:string,header?:string) {
    const browser=cookieValue(header,LOGIN);
    if(!browser || !/^[A-Za-z0-9_-]{43}$/.test(state)) return false;
    const {rows}=await db.query('DELETE FROM auth_challenges WHERE state_hash=$1 AND browser_hash=$2 AND directory_admin IS NOT NULL RETURNING directory_admin',
      [digest(state),digest(browser)]);
    return rows.length>0;
  }

  async function cancelEngineerLogin(state:string,header?:string) {
    const browser=cookieValue(header,LOGIN);
    expect(cfg.engineerReader && browser && /^[A-Za-z0-9_-]{43}$/.test(state),403,'登录请求无效或已过期');
    const {rows:[challenge]}=await db.query(`DELETE FROM auth_challenges WHERE state_hash=$1 AND browser_hash=$2
      AND expires_at>now() AND audience='engineer' RETURNING return_path`,[digest(state),digest(browser)]);
    expect(challenge?.return_path,403,'登录请求无效或已过期');
    return {returnPath:challenge.return_path as string,setCookie:cookie(LOGIN,'',0)};
  }

  async function finishLogin(input:{code:string;state:string;cookie?:string;expectedId?:string}) {
    configured();
    const browser = cookieValue(input.cookie,LOGIN);
    if (!browser || !/^[A-Za-z0-9_-]{43}$/.test(input.state) || !input.code || typeof input.code!=='string' || input.code.length>4096)
      throw new FeishuBindingError('session','登录请求无效或已过期');
    const {rows:[challenge]}=await db.query(
      'DELETE FROM auth_challenges WHERE state_hash=$1 AND browser_hash=$2 AND expires_at>now() AND audience=$3 RETURNING verifier,review_id,directory_admin,return_path',
      [digest(input.state),digest(browser),audience]);
    if (!challenge) throw new FeishuBindingError('session','登录请求无效或已过期');
    const token=await provider('authen/v2/oauth/token',{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({grant_type:'authorization_code',client_id:cfg.appId,client_secret:cfg.appSecret,
        redirect_uri:cfg.redirectUri,code:input.code,code_verifier:challenge.verifier})});
    if (typeof token.access_token!=='string' || !Number.isInteger(token.expires_in) || token.expires_in<=0)
      throw new HttpError(401,'飞书未返回有效凭证');
    const {id} = await identity(token.access_token);
    if (input.expectedId && id!==input.expectedId) throw new FeishuBindingError('admin','本次登录身份与指定管理员不符');
    if (challenge.directory_admin && id!==challenge.directory_admin) throw new FeishuBindingError('admin','请使用发起通讯录授权的管理员账号');
    const session = nonce(), age=Math.min(token.expires_in,7200);
    await db.tx(async tx=>{
      await tx.query('INSERT INTO auth_members(tenant_key,open_id) VALUES ($1,$2) ON CONFLICT DO NOTHING',[cfg.tenantKey,id]);
      const {rows:[member]}=await tx.query('SELECT active FROM auth_members WHERE tenant_key=$1 AND open_id=$2 FOR SHARE',[cfg.tenantKey,id]);
      if (!member?.active) throw new FeishuBindingError('disabled','成员权限已停用');
      await tx.query("INSERT INTO auth_sessions(session_hash,tenant_key,open_id,csrf,token_cipher,expires_at,audience) VALUES ($1,$2,$3,$4,$5,now()+$6*interval '1 second',$7)",
        [digest(session),cfg.tenantKey,id,nonce(),seal(token.access_token,cfg.appSecret),age,audience]);
    });
    return {id,returnPath:challenge.return_path as string|null,reviewId:challenge.review_id as string|null,directoryAuthorized:!!challenge.directory_admin,setCookie:[cookie(SESSION,session,age),cookie(LOGIN,'',0)]};
  }

  async function current(header?:string):Promise<Principal> {
    configured();
    const session=cookieValue(header,SESSION);
    if (!session) throw new HttpError(401,'请先登录');
    const key=[digest(session),cfg.tenantKey,audience];
    const {rows:[record]}=await db.query(`SELECT open_id,token_cipher FROM auth_sessions
      WHERE session_hash=$1 AND tenant_key=$2 AND expires_at>now() AND audience=$3`,key);
    if (!record) throw new HttpError(401,'会话已过期');
    const user=await identity(unseal(record.token_cipher,cfg.appSecret));
    if (user.id!==record.open_id) throw new HttpError(403,'会话身份不匹配');
    // Recheck local session and roles after the remote call, which can outlive a revocation.
    const {rows:[member]}=await db.query(`SELECT s.csrf,m.roles,m.active FROM auth_sessions s
      JOIN auth_members m USING(tenant_key,open_id)
      WHERE s.session_hash=$1 AND s.tenant_key=$2 AND s.expires_at>now() AND s.audience=$3`,key);
    if (!member) throw new HttpError(401,'会话已过期');
    if (!member.active) throw new HttpError(403,'成员权限已停用');
    return {id:record.open_id,roles:member.roles,csrf:member.csrf,displayName:user.displayName};
  }

  async function authorizeWrite(header:string|undefined,origin:unknown,csrf:unknown,roles:string[] = []) {
    if (!origin || origin!==cfg.origin) throw new HttpError(403,'请求来源未获授权');
    const actor=await current(header);
    if (!secureEqual(actor.csrf,csrf)) throw new HttpError(403,'CSRF 令牌无效');
    if (roles.length && !roles.some(role=>actor.roles.includes(role))) throw new HttpError(403,'角色权限不足');
    return actor;
  }

  async function logout(header?:string) {
    const token=cookieValue(header,SESSION);
    if (token) await db.query('DELETE FROM auth_sessions WHERE session_hash=$1 AND audience=$2',[digest(token),audience]);
    return {setCookie:cookie(SESSION,'',0)};
  }

  async function setMember(actor:Principal,input:{id:string;roles:string[];active:boolean}) {
    if (!input || typeof input.id!=='string' || !/^ou_[A-Za-z0-9_-]{1,128}$/.test(input.id) ||
        !Array.isArray(input.roles) || input.roles.length>4 || !input.roles.every(r=>roleNames.includes(r)) || typeof input.active!=='boolean')
      throw new HttpError(422,'成员配置无效');
    const roles=[...new Set(['member',...input.roles])];
    await db.tx(async tx=>{
      if (cfg.adminConsole) await tx.query("SELECT pg_advisory_xact_lock(hashtext($1))",['admin-members/'+cfg.tenantKey]);
      const {rows:[admin]}=await tx.query('SELECT roles,active FROM auth_members WHERE tenant_key=$1 AND open_id=$2 FOR UPDATE',[cfg.tenantKey,actor.id]);
      if (!admin?.active || !admin.roles.includes('admin')) throw new HttpError(403,'需要管理员权限');
      if (cfg.adminConsole && actor.id===input.id && (!input.active || !roles.includes('admin'))) {
        const {rows}=await tx.query("SELECT 1 FROM auth_members WHERE tenant_key=$1 AND active AND roles @> ARRAY['admin'] AND open_id<>$2 LIMIT 1",
          [cfg.tenantKey,input.id]);
        if (!rows.length) throw new HttpError(409,'请先授权另一位管理员，再变更自己的权限');
      }
      await tx.query(`INSERT INTO auth_members(tenant_key,open_id,roles,active) VALUES($1,$2,$3,$4)
        ON CONFLICT(tenant_key,open_id) DO UPDATE SET roles=excluded.roles,active=excluded.active`,[cfg.tenantKey,input.id,roles,input.active]);
      if (!input.active) await tx.query('DELETE FROM auth_sessions WHERE tenant_key=$1 AND open_id=$2',[cfg.tenantKey,input.id]);
      await tx.query("INSERT INTO audit(actor,action,resource,info) VALUES($1,'member.set',$2,$3)",[actor.id,input.id,JSON.stringify({tenant:cfg.tenantKey,roles,active:input.active})]);
    });
    return {id:input.id,roles,active:input.active};
  }

  async function listMembers() {
    return (await db.query('SELECT open_id AS id,roles,active FROM auth_members WHERE tenant_key=$1 ORDER BY open_id',[cfg.tenantKey])).rows;
  }
  async function searchPeople(header:string|undefined,id:string,params:URLSearchParams) {
    const query=params.get('q')?.trim(),pageToken=params.get('pageToken');
    expect(query && query.length<=100,422,'请输入 1 至 100 个字符的姓名关键词');
    expect(!pageToken || pageToken.length<=2048,422,'目录分页参数无效');
    const {rows:[record]}=await db.query(`SELECT token_cipher FROM auth_sessions JOIN auth_members USING (tenant_key,open_id)
      WHERE session_hash=$1 AND tenant_key=$2 AND open_id=$3 AND expires_at>now()
      AND audience='workbench' AND active AND roles @> ARRAY['admin']`,[digest(cookieValue(header,SESSION)),cfg.tenantKey,id]);
    expect(record,403,'请使用已登录的企业管理员账号搜索通讯录');
    const search=new URLSearchParams({query,page_size:'20'});
    if (pageToken) search.set('page_token',pageToken);
    const {data}=await provider('search/v1/user?'+search,{headers:{
      'Content-Type':'application/json; charset=utf-8',Authorization:'Bearer '+unseal(record.token_cipher,cfg.appSecret)
    }},true);
    expect(data && (Array.isArray(data.users) || (data.users==null && data.has_more===false)),502,'飞书通讯录返回格式异常');
    const users=new Map<string,{id:string;name:string}>();
    for(const user of data.users ?? []) {
      if (typeof user?.open_id==='string' && /^ou_[A-Za-z0-9_-]{1,128}$/.test(user.open_id) && typeof user.name==='string' && user.name.trim())
        users.set(user.open_id,{id:user.open_id,name:user.name.trim().slice(0,200)});
    }
    expect(!data.has_more || (typeof data.page_token==='string' && data.page_token),502,'飞书通讯录分页信息缺失，请重新搜索');
    return {items:[...users.values()],pageToken:data.has_more?data.page_token as string:null};
  }
  return {startLogin,finishLogin,cancelDirectoryLogin,cancelEngineerLogin,current,authorizeWrite,logout,setMember,listMembers,searchPeople};
}

