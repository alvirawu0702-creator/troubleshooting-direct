import {createHash,randomBytes,scrypt,timingSafeEqual} from 'node:crypto';
import type {IncomingMessage} from 'node:http';
import type {Db} from './db.ts';
import {requireRole,type Principal} from './auth.ts';
import {expect} from './errors.ts';

const bootstrapId='pwd_b1c1604e-fa92-4f81-8e45-ff04de6ad949';
const bootstrapVerifier='e641ed6cef01831a8dac5b2c5f2e5a8a:fadcf7c32260d44a8dcf49e48df8783e800f3709af8f473d75380d40ed3e514312d6ecd58e63ad01dbeca580bec805ace492c13484e5a7566fbc65b363ccc814';
const nonce=()=>randomBytes(32).toString('base64url');
const digest=(text:string)=>createHash('sha256').update(text).digest('hex');
const hash=(password:string,salt:string)=>new Promise<Buffer>((resolve,reject)=>{
  scrypt(password,Buffer.from(salt,'hex'),64,{N:32768,r:8,p:1,maxmem:64*1024*1024},(err,value)=>err?reject(err):resolve(value));
});
async function matches(password:string,verifier:string) {
  const [salt,key]=verifier.split(':');
  return timingSafeEqual(await hash(password,salt),Buffer.from(key,'hex'));
}
function usernameOf(value:unknown) {
  return typeof value==='string' && /^[A-Za-z0-9._-]{1,64}$/.test(value.trim())?value.trim().toLowerCase():'';
}
type Actor=Principal & {tenant:string};
function directLocal(req:IncomingMessage,origin:string) {
  return origin.startsWith('http://127.0.0.1:') && ['127.0.0.1','::1','::ffff:127.0.0.1'].includes(req.socket.remoteAddress??'') &&
    !Object.keys(req.headers).some(name=>name==='forwarded' || name.startsWith('x-forwarded-') || name==='x-real-ip');
}
function cookieName(origin:string) {
  return origin.startsWith('https:')?'__Host-flow-password':'flow-password-'+new URL(origin).port;
}
function sessionCookie(origin:string,value:string,age:number) {
  return cookieName(origin)+'='+value+(origin.startsWith('https:')?'; Path=/; Secure':'; Path=/admin/')+'; HttpOnly; SameSite=Lax; Max-Age='+age;
}
function token(req:IncomingMessage,origin:string) {
  const prefix=cookieName(origin)+'=';
  const value=req.headers.cookie?.split(';').map(v=>v.trim()).find(v=>v.startsWith(prefix))?.slice(prefix.length);
  return value && /^[A-Za-z0-9_-]{43}$/.test(value)?digest(value):undefined;
}
export async function createPasswordAccounts(db:Db,hosted?:{initialPassword?:string}) {
  // Stable identity ensures the bootstrap is never recreated after renaming or disabling it.
  if(hosted) {
    await db.tx(async tx=>{
      await tx.query("SELECT pg_advisory_xact_lock(hashtext('workspace-password-accounts'))");
      const {rows:[existing]}=await tx.query('SELECT bootstrap,active FROM admin_password_accounts WHERE id=$1 FOR UPDATE',[bootstrapId]);
      if(existing && (!existing.bootstrap || !existing.active))return;
      const secret=hosted.initialPassword;
      expect(typeof secret==='string' && secret.length>=16 && secret.length<=128,500,'首次部署请设置 16 至 128 个字符的 ADMIN_INITIAL_PASSWORD');
      const salt=randomBytes(16).toString('hex'),verifier=salt+':'+(await hash(secret,salt)).toString('hex');
      if(existing) {
        await tx.query('UPDATE admin_password_accounts SET verifier=$2,bootstrap=false WHERE id=$1',[bootstrapId,verifier]);
        await tx.query('DELETE FROM admin_password_sessions WHERE account_id=$1',[bootstrapId]);
      } else await tx.query("INSERT INTO admin_password_accounts(id,username,role,verifier) VALUES($1,'admin','admin',$2)",[bootstrapId,verifier]);
    });
  } else await db.query("INSERT INTO admin_password_accounts(id,username,role,verifier,bootstrap) VALUES($1,'admin','admin',$2,true) ON CONFLICT DO NOTHING",[bootstrapId,bootstrapVerifier]);
  const attempts=new Map<string,{until:number;count:number}>();
  let pending=0;
  async function login(req:IncomingMessage,input:Record<string,unknown>,origin:string,tenant:string) {
    expect(req.headers.origin===origin,403,'登录请求来源无效');
    const username=usernameOf(input.username),password=input.password;
    const local=directLocal(req,origin);
    const denied=local?'账号或密码不正确，或该账号当前不可用':'登录失败。初始密码仅限本机使用，远程登录请使用管理员设置的密码。';
    expect(username && typeof password==='string' && password.length>0 && password.length<=128,401,denied);
    const now=Date.now();
    for(const [key,bucket] of attempts)if(bucket.until<=now)attempts.delete(key);
    const bucket=attempts.get(username)??{until:now+5*60*1000,count:0};
    expect(bucket.count<10 && pending<8 && (attempts.has(username)||attempts.size<2048),429,'登录尝试过于频繁，请稍后重试');
    attempts.set(username,bucket);bucket.count++;pending++;
    try {
      const {rows:[account]}=await db.query('SELECT id,verifier FROM admin_password_accounts WHERE username=$1',[username]);
      const verified=await matches(password,account?.verifier??bootstrapVerifier);
      expect(verified && account,401,denied);
      const sessionToken=nonce();
      await db.tx(async tx=>{
        const {rows:[current]}=await tx.query('SELECT active,bootstrap,verifier FROM admin_password_accounts WHERE id=$1 AND username=$2 FOR SHARE',[account.id,username]);
        expect(current?.active && current.verifier===account.verifier && (!current.bootstrap || local),401,denied);
        await tx.query('DELETE FROM admin_password_sessions WHERE expires_at<=now() OR token_hash=$1',[token(req,origin)??'']);
        await tx.query("INSERT INTO admin_password_sessions VALUES($1,$2,$3,$4,now()+interval '8 hours')",[digest(sessionToken),tenant,account.id,nonce()]);
      });
      attempts.delete(username);
      return sessionCookie(origin,sessionToken,28800);
    } finally {pending--;}
  }
  async function current(req:IncomingMessage,origin:string,tenant:string):Promise<Actor|undefined> {
    const hashed=token(req,origin);
    if(!hashed)return;
    const {rows:[a]}=await db.query(`SELECT a.id,a.username,a.role,a.bootstrap,s.csrf FROM admin_password_sessions s JOIN admin_password_accounts a
      ON a.id=s.account_id WHERE s.token_hash=$1 AND s.tenant_key=$2 AND s.expires_at>now() AND a.active`,[hashed,tenant]);
    if(!a || (a.bootstrap && !directLocal(req,origin)))return;
    return {id:a.id,roles:['member',a.role],displayName:a.username,csrf:a.csrf,tenant};
  }
  async function logout(req:IncomingMessage,origin:string) {
    const hashed=token(req,origin);
    if(hashed)await db.query('DELETE FROM admin_password_sessions WHERE token_hash=$1',[hashed]);
    return sessionCookie(origin,'',0);
  }
  const list=async()=>({items:(await db.query('SELECT id,username,role,active FROM admin_password_accounts ORDER BY username')).rows});
  async function save(actor:Actor,id:string|undefined,input:Record<string,unknown>) {
    const username=input.username===undefined?undefined:usernameOf(input.username);
    const {role,active,password}=input;
    expect((id && username===undefined) || !!username,422,'账号须由 1 至 64 个英文字母、数字、点、短横线或下划线组成');
    expect((id && role===undefined) || role==='admin' || role==='editor',422,'请选择管理员或编辑者');
    expect(active===undefined || typeof active==='boolean',422,'账号状态无效');
    const setPassword=password!==undefined && password!=='';
    expect((id && !setPassword) || (typeof password==='string' && password.length>=8 && password.length<=128),422,'密码长度须为 8 至 128 个字符');
    let verifier:string|undefined;
    if(setPassword) {
      expect(!await matches(password as string,bootstrapVerifier),422,'请使用与初始密码不同的新密码');
      const salt=randomBytes(16).toString('hex');
      verifier=salt+':'+(await hash(password as string,salt)).toString('hex');
    }
    return db.tx(async tx=>{
      await tx.query("SELECT pg_advisory_xact_lock(hashtext('workspace-password-accounts'))");
      await requireRole(tx,actor.tenant,actor.id,['admin']);
      const columns='id,username,role,active';
      const old=id?(await tx.query('SELECT '+columns+' FROM admin_password_accounts WHERE id=$1 FOR UPDATE',[id])).rows[0]:undefined;
      expect(!id || old,404,'账号不存在');
      const name=username??old.username, newRole=role??old.role, enabled=active??old?.active??true;
      if(old && old.username===name && old.role===newRole && old.active===enabled && !setPassword)return old;
      if(old?.active && old.role==='admin' && (!enabled || newRole!=='admin')) {
        const other=await tx.query(`SELECT id FROM admin_password_accounts WHERE id<>$1 AND role='admin' AND active
          UNION ALL SELECT open_id FROM auth_members WHERE tenant_key=$2 AND tenant_key<>'local_authoring' AND active AND roles @> ARRAY['admin']
          LIMIT 1`,[id,actor.tenant]);
        expect(other.rows.length,409,'请先启用另一位管理员，再停用或降级最后一位管理员');
      }
      expect(!(await tx.query("SELECT 1 FROM admin_password_accounts WHERE username=$1 AND id<>$2",[name,id??''])).rows.length,409,'账号名已存在');
      const {rows:[saved]}=old?await tx.query(`UPDATE admin_password_accounts SET username=$2,role=$3,active=$4,verifier=COALESCE($5,verifier),
        bootstrap=bootstrap AND $5 IS NULL WHERE id=$1 RETURNING `+columns,[id,name,newRole,enabled,verifier??null]):
        await tx.query('INSERT INTO admin_password_accounts(username,role,active,verifier) VALUES($1,$2,$3,$4) RETURNING '+columns,[name,newRole,enabled,verifier]);
      if(old)await tx.query('DELETE FROM admin_password_sessions WHERE account_id=$1',[id]);
      await tx.query('INSERT INTO audit(actor,action,resource,info) VALUES($1,$2,$3,$4)',[actor.id,old?'account.update':'account.create',saved.id,JSON.stringify({username:name,role:newRole,active:enabled})]);
      return {...saved,...(saved.id===actor.id && {requiresLogin:true})};
    });
  }
  return {login,current,logout,list,save};
}
