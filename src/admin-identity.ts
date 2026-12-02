import {randomBytes,timingSafeEqual} from 'node:crypto';
import {createPasswordAccounts} from './admin-passwords.ts';
import type {IncomingMessage,ServerResponse} from 'node:http';
import {createAuth,FeishuBindingError,requireRole,type Principal} from './auth.ts';
import {openAdminSettings} from './admin-settings.ts';
import {rememberApprovalCandidates} from './admin-approval-settings.ts';
import type {Db} from './db.ts';
import {expect,HttpError} from './errors.ts';

type Options={localOrigin:string;publicOrigin?:string;directory:string;env?:NodeJS.ProcessEnv;transport?:typeof fetch};
type Config={appId:string;appSecret:string;tenantKey:string;origin:string;adminOpenId:string;verificationToken?:string;encryptKey?:string};
type Actor=Principal & {tenant:string};
type Mode='local'|'feishu'|'incomplete';
const callback='/admin/auth/callback';
const loginPath='/admin/auth/login';
const directoryPath='/admin/auth/directory';
const verifyPath='/admin/auth/verify',startPath='/admin/auth/pair',finishPath='/admin/auth/finish';
const localTenant='local_authoring', localId='local_editor';
const openIdPattern=/^ou_[a-zA-Z0-9_-]{1,128}$/;
function equal(a:unknown,b:string) {
  return typeof a==='string' && Buffer.byteLength(a)===Buffer.byteLength(b) && timingSafeEqual(Buffer.from(a),Buffer.from(b));
}
function validOrigin(value:string,loopback:string) {
  if (value===loopback) return true;
  try {const url=new URL(value);return url.protocol==='https:' && url.origin===value;} catch {return false;}
}
function configProblems(cfg:Config,loopback:string) {
  const result:string[]=[];
  if (!/^cli_[A-Za-z0-9_-]{1,128}$/.test(cfg.appId)) result.push('App ID');
  if (!cfg.appSecret || cfg.appSecret.length>1024 || /[\s\x00-\x1f\x7f]/u.test(cfg.appSecret)) result.push('App Secret');
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(cfg.tenantKey) || cfg.tenantKey===localTenant) result.push('Tenant Key');
  if (!validOrigin(cfg.origin,loopback)) result.push('后台访问地址');
  if (cfg.adminOpenId && !openIdPattern.test(cfg.adminOpenId)) result.push('管理员 Open ID');
  for (const [value,label] of [[cfg.verificationToken,'Verification Token'],[cfg.encryptKey,'Encrypt Key']]) {
    if (value && !/^[\x21-\x7e]{1,512}$/.test(value)) result.push(label!);
  }
  return result;
}

export async function createAdminIdentity(db:Db,options:Options) {
  const {directory}=options;
  const loopback=new URL(options.localOrigin);
  const localOrigin=loopback.origin;
  expect(loopback.protocol==='http:' && loopback.hostname==='127.0.0.1' && loopback.href===localOrigin+'/',500,'本机后台地址配置无效');
  const publicOrigin=options.publicOrigin;
  if(publicOrigin)expect(validOrigin(publicOrigin,'') && publicOrigin.startsWith('https://'),500,'生产后台需要完整的 HTTPS 公网地址');
  const defaultOrigin=publicOrigin || localOrigin;
  const env=options.env ?? process.env;
  const environmentConfig:Config={appId:env.FEISHU_APP_ID||'',appSecret:env.FEISHU_APP_SECRET||'',
    tenantKey:env.FEISHU_TENANT_KEY||'',origin:env.APP_ORIGIN||'',adminOpenId:env.FEISHU_ADMIN_OPEN_ID||'',
    verificationToken:env.FEISHU_VERIFICATION_TOKEN||'',encryptKey:env.FEISHU_ENCRYPT_KEY||''};
  const managedBy=[environmentConfig.appId,environmentConfig.appSecret,environmentConfig.tenantKey,
    publicOrigin?'':environmentConfig.origin,environmentConfig.adminOpenId].some(Boolean) ? 'environment' : 'local';
  // A login-only loopback installation needs no domain. Other HTTP origins are rejected.
  if (publicOrigin || !environmentConfig.origin) environmentConfig.origin=defaultOrigin;
  const storage=openAdminSettings(directory);
  const saved=storage.readSecret<Config>('feishu');
  let config=managedBy==='environment' ? environmentConfig : saved;
  if(publicOrigin && config)config={...config,origin:publicOrigin};
  // Optional event keys can be provisioned independently of an existing local OAuth binding.
  if (managedBy==='local' && config) config={...config,verificationToken:config.verificationToken || env.FEISHU_VERIFICATION_TOKEN,
    encryptKey:config.encryptKey || env.FEISHU_ENCRYPT_KEY};
  let mode:Mode='incomplete';
  let auth:ReturnType<typeof createAuth>|undefined;
  let missing:string[]=[];
  const passwords=await createPasswordAccounts(db,publicOrigin?{initialPassword:env.ADMIN_INITIAL_PASSWORD}:undefined);
  const pairingCookie='flow_admin_pair_'+(loopback.port || '80');
  const nonce=()=>randomBytes(32).toString('base64url');
  const cookieFor=(value:string,seconds:number)=>pairingCookie+'='+value+'; Path=/admin/; HttpOnly; SameSite=Lax; Max-Age='+seconds;
  const isPairedBrowser=(req:IncomingMessage,value:string)=>req.headers.cookie?.split(';').some(field=>equal(field.trim(),pairingCookie+'='+value));
  const service=(next:Config)=>createAuth(db,{...next,redirectUri:next.origin+callback,adminConsole:true},options.transport);
  type Pairing={browser:string;config:Config;actor:Actor;auth:ReturnType<typeof createAuth>;
    handoff:string;state:string;receipt:string;verifiedId:string;expires:number};
  let pairing:Pairing|undefined;

  // Keep the workspace binding in its database so losing credentials can never unlock local editing.
  await db.query(`CREATE TABLE IF NOT EXISTS admin_workspace_identity(
    singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton), tenant_key text NOT NULL,
    app_id text NOT NULL, provisioned boolean NOT NULL DEFAULT false)`);
  const binding=async(tx:Db)=>(await tx.query('SELECT tenant_key,app_id,provisioned FROM admin_workspace_identity WHERE singleton FOR UPDATE')).rows[0];
  async function bind(tx:Db,next:Config) {
    const first=await tx.query('INSERT INTO admin_workspace_identity(tenant_key,app_id) VALUES($1,$2) ON CONFLICT DO NOTHING RETURNING singleton',[next.tenantKey,next.appId]);
    const record=await binding(tx);
    expect(record.tenant_key===next.tenantKey && record.app_id===next.appId,409,'此工作区已绑定其他飞书租户或应用');
    if(first.rows.length) {
      await tx.query('DELETE FROM admin_password_sessions WHERE tenant_key=$1',[localTenant]);
      await tx.query("UPDATE review SET tenant_key=$1 WHERE tenant_key=$2 AND publication_mode='direct'",[next.tenantKey,localTenant]);
    }
    if (!record.provisioned) {
      const admins=await tx.query("SELECT 1 FROM auth_members WHERE tenant_key=$1 AND roles @> ARRAY['admin'] LIMIT 1",[next.tenantKey]);
      if (!admins.rows.length && next.adminOpenId) {
        const grant=await tx.query(`INSERT INTO auth_members(tenant_key,open_id,roles) VALUES($1,$2,ARRAY['member','admin'])
          ON CONFLICT(tenant_key,open_id) DO UPDATE SET roles=ARRAY['member','admin'] WHERE auth_members.active RETURNING open_id`,
        [next.tenantKey,next.adminOpenId]);
        expect(grant.rows.length,409,'指定的首位管理员已停用');
      }
      if (admins.rows.length || next.adminOpenId) await tx.query('UPDATE admin_workspace_identity SET provisioned=true WHERE singleton');
    }
    await tx.query('UPDATE auth_members SET active=false WHERE tenant_key=$1 AND open_id=$2',[localTenant,localId]);
  }
  function activate(next:Config) {
    config=next;
    auth=service(next);
    mode='feishu';missing=[];
  }
  const pinned=await binding(db);
  if (!config && !pinned) {
    mode='local';
    await db.query('UPDATE auth_members SET active=false WHERE tenant_key=$1 AND open_id=$2',[localTenant,localId]);
  } else if (config) {
    missing=configProblems(config,localOrigin);
    if (pinned && (pinned.tenant_key!==config.tenantKey || pinned.app_id!==config.appId)) missing.push('原工作区绑定的飞书应用与租户');
    if (!missing.length) {
      const ready=config;
      await db.tx(tx=>bind(tx,ready));
      activate(ready);
    }
  } else {missing=['原工作区的飞书登录配置'];}

  function checkHost(req:IncomingMessage) {
    const host=req.headers.host;
    if(publicOrigin) {
      expect(host===new URL(publicOrigin).host,403,'后台访问地址不匹配');
      return;
    }
    const primary=auth && config ? new URL(config.origin).host : null;
    const path=req.url?.split('?')[0];
    if (pairing && pairing.expires>Date.now() && [startPath,callback].includes(path ?? '') &&
      host===new URL(pairing.config.origin).host && pairing.config.origin!==localOrigin) return;
    expect(host===loopback.host || (primary && host===primary),403,'后台访问地址不匹配');
    if (mode==='local') expect(!req.headers.forwarded && !req.headers['x-forwarded-host'] && !req.headers['x-forwarded-for'] &&
      !req.headers['x-forwarded-proto'],403,'请在本机浏览器进入后台完成飞书配置');
  }
  const tenant=()=>mode==='feishu'?config!.tenantKey:pinned?.tenant_key??localTenant;
  const originFor=(req:IncomingMessage)=>publicOrigin || (req.headers.host===loopback.host?localOrigin:config!.origin);
  async function loginPassword(req:IncomingMessage,res:ServerResponse,body:Record<string,unknown>) {
    checkHost(req);
    const session=await passwords.login(req,body,originFor(req),tenant());
    const cookies=[session];
    if(auth)cookies.push((await auth.logout(req.headers.cookie)).setCookie);
    res.setHeader('Set-Cookie',cookies);
    return {signedIn:true};
  }
  async function session(req:IncomingMessage,_res:ServerResponse) {
    checkHost(req);
    let actor=await passwords.current(req,originFor(req),tenant());
    if (!actor && auth && config) {
      try {actor={...await auth.current(req.headers.cookie),tenant:config.tenantKey};}
      catch(e) {if (!(e instanceof HttpError && e.status===401)) throw e;}
    }
    const roles=actor?.roles ?? [];
    const loginMethod=actor?(actor.id.startsWith('pwd_')?'password':'feishu'):null;
    return {mode,loginMethod,organizationName:'Melody吴小贤',authenticated:!!actor,id:actor?.id ?? null,displayName:actor?.displayName ?? null,roles,
      csrf:actor?.csrf ?? null,tenant:actor?.tenant ?? null,loginUrl:auth && config ? config.origin+loginPath : null,
      canManage:roles.includes('admin'),canEdit:roles.includes('admin') || roles.includes('editor'),missing};
  }
  async function authorize(req:IncomingMessage,roles:string[],write:boolean):Promise<Actor> {
    checkHost(req);
    const origin=originFor(req);
    let actor=await passwords.current(req,origin,tenant());
    if (actor) {
      if (write) expect(req.headers.origin===origin && equal(req.headers['x-csrf-token'],actor.csrf),403,'请求来源或会话令牌无效，请刷新页面');
    } else {
      expect(mode!=='local',401,'请先登录自助排障平台');
      expect(auth && config,503,'飞书登录配置不完整，请检查服务端配置');
      const identity=write ? await auth.authorizeWrite(req.headers.cookie,req.headers.origin,req.headers['x-csrf-token'],roles)
        : await auth.current(req.headers.cookie);
      actor={...identity,tenant:config.tenantKey};
    }
    expect(!roles.length || roles.some(role=>actor.roles.includes(role)),403,'当前成员的后台权限不足');
    return actor;
  }
  function settings() {
    const origin=config?.origin || defaultOrigin;
    return {mode,configured:mode==='feishu',appId:config?.appId || '',tenantKey:config?.tenantKey || '',origin,redirectUri:origin+callback,
      hasAppSecret:!!config?.appSecret,hasVerificationToken:!!config?.verificationToken,hasEncryptKey:!!config?.encryptKey,managedBy,missing};
  }
  async function persist(next:Config,actor:Actor) {
    await db.tx(async tx=>{
      await tx.query("SELECT pg_advisory_xact_lock(hashtext('admin-workspace-setup'))");
      const record=await binding(tx);
      // Recheck the request principal under lock. Concurrent setup requests cannot supersede the first binding.
      if (record) expect(actor.tenant===record.tenant_key && actor.tenant!==localTenant,409,'工作区已启用飞书，请重新登录');
      else expect(actor.tenant===localTenant && actor.id.startsWith('pwd_'),403,'请使用密码管理员设置首位飞书管理员');
      await requireRole(tx,actor.tenant,actor.id,['admin']);
      await bind(tx,next);
      storage.writeSecret('feishu',next);
    });
    activate(next);
  }
  async function configure(body:Record<string,unknown>,actor:Actor,req:IncomingMessage,res:ServerResponse) {
    expect(managedBy==='local',409,'飞书设置由服务端环境管理');
    const field=(key:string)=>typeof body[key]==='string' ? (body[key] as string).trim() : '';
    const next:Config={appId:field('appId'),tenantKey:field('tenantKey'),origin:field('origin') || defaultOrigin,
      appSecret:field('appSecret') || config?.appSecret || '',adminOpenId:field('adminOpenId'),
      verificationToken:field('verificationToken') || config?.verificationToken || env.FEISHU_VERIFICATION_TOKEN || '',
      encryptKey:field('encryptKey') || config?.encryptKey || env.FEISHU_ENCRYPT_KEY || ''};
    const problems=configProblems(next,localOrigin);
    if(publicOrigin)expect(next.origin===publicOrigin,422,'后台访问地址须与生产域名一致');
    expect(!problems.length,422,'请检查'+problems.join('、'));
    if (auth && config) {
      expect(next.appId===config.appId && next.tenantKey===config.tenantKey,409,'此工作区已绑定其他飞书租户或应用');
      next.adminOpenId=config.adminOpenId;
    } else {
      expect(mode==='local' && actor.id.startsWith('pwd_') && actor.tenant===localTenant,403,'请使用密码管理员验证首位飞书管理员');
    }
    // Reverify changed credentials before replacing a working login configuration.
    await requireRole(db,actor.tenant,actor.id,['admin']);
    if (auth && config && next.appSecret===config.appSecret && next.origin===config.origin) {
      if (next.verificationToken!==(config.verificationToken||'') || next.encryptKey!==(config.encryptKey||'')) await persist(next,actor);
      return settings();
    }
    // Pair at the browser origin that submitted the configuration, including an already-bound HTTPS console.
    const sourceOrigin=auth && config ? config.origin : defaultOrigin;
    expect(req.headers.origin===sourceOrigin,403,'配置请求来源无效');
    expect(!pairing || pairing.expires<=Date.now() || isPairedBrowser(req,pairing.browser),409,'另一浏览器正在验证飞书配置，请稍后重试');
    const current:Pairing={browser:nonce(),actor,config:next,auth:service(next),handoff:'',state:'',receipt:'',verifiedId:'',expires:Date.now()+600000};
    pairing=current;
    const timer=setTimeout(()=>{if(pairing===current) pairing=undefined;},600000);
    timer.unref();
    res.setHeader('Set-Cookie',cookieFor(current.browser,600)+(sourceOrigin.startsWith('https:') ? '; Secure' : ''));
    return {...settings(),verificationUrl:sourceOrigin+verifyPath};
  }
  async function verify(req:IncomingMessage,res:ServerResponse,url:URL) {
    const path=url.pathname;
    const p=pairing;
    const sourceOrigin=auth && config ? config.origin : defaultOrigin;
    const redirect=(location:string)=>res.writeHead(302,{Location:location}).end();
    const back=(reason:string)=>redirect(sourceOrigin+'/admin/?setup='+reason+'#settings');
    if (!p || p.expires<=Date.now()) {back('expired');return;}
    const sourceHost=new URL(sourceOrigin).host,destinationHost=new URL(p.config.origin).host;
    if(path===verifyPath) {
      expect(req.headers.host===sourceHost && isPairedBrowser(req,p.browser),403,'请使用发起配置的浏览器');
      p.handoff=nonce();
      redirect(p.config.origin+startPath+'?request='+p.handoff);
    } else if(path===startPath) {
      expect(req.headers.host===destinationHost && p.handoff && equal(url.searchParams.get('request'),p.handoff),403,'飞书验证入口已失效');
      p.handoff='';
      const login=await p.auth.startLogin();
      p.state=new URL(login.url).searchParams.get('state')!;
      res.writeHead(302,{Location:login.url,'Set-Cookie':login.setCookie}).end();
    } else if(path===callback) {
      expect(req.headers.host===destinationHost && p.state && equal(url.searchParams.get('state'),p.state),403,'飞书验证回调已失效');
      p.state='';
      if (url.searchParams.has('error')) {back('cancelled');return;}
      try {
        const proof=await p.auth.finishLogin({code:url.searchParams.get('code') || '',state:url.searchParams.get('state') || '',
          cookie:req.headers.cookie,expectedId:auth && !p.actor.id.startsWith('pwd_') ? p.actor.id : p.config.adminOpenId});
        if(pairing!==p || p.expires<=Date.now()) {back('expired');return;}
        p.verifiedId=proof.id;
        p.receipt=nonce();
        // The session only becomes usable with the matching configuration. Activation also requires the initiating browser's pair cookie.
        res.writeHead(302,{Location:sourceOrigin+finishPath+'?receipt='+p.receipt,'Set-Cookie':proof.setCookie}).end();
      } catch(e) {
        if (!(e instanceof HttpError)) throw e;
        back(e instanceof FeishuBindingError ? 'mismatch&cause='+e.causeCode : e.status===403 ? 'mismatch' : 'failed');
      }
    } else {
      expect(req.headers.host===sourceHost && isPairedBrowser(req,p.browser),403,'请使用发起配置的浏览器完成验证');
      expect(p.verifiedId && p.receipt && equal(url.searchParams.get('receipt'),p.receipt),403,'飞书验证回执无效');
      p.receipt='';
      if (!auth) p.config.adminOpenId=p.verifiedId;
      await persist(p.config,p.actor);
      pairing=undefined;
      res.writeHead(302,{Location:p.config.origin+'/admin/','Set-Cookie':cookieFor('',0)+(sourceOrigin.startsWith('https:') ? '; Secure' : '')}).end();
    }
  }
  async function handle(req:IncomingMessage,res:ServerResponse,url:URL) {
    const path=url.pathname;
    if (![loginPath,directoryPath,callback,verifyPath,startPath,finishPath,'/admin/api/logout'].includes(path)) return false;
    checkHost(req);
    if (path==='/admin/api/logout') {
      expect(req.method==='POST',405,'请使用 POST 退出');
      await authorize(req,[],true);
      const clear=[await passwords.logout(req,originFor(req))];
      if(auth)clear.push((await auth.logout(req.headers.cookie)).setCookie);
      res.writeHead(200,{'Set-Cookie':clear,'Content-Type':'application/json; charset=utf-8'}).end(JSON.stringify({signedOut:true}));
      return true;
    }
    expect(req.method==='GET',405,'请使用 GET 登录');
    if ([verifyPath,startPath,finishPath].includes(path) || (path===callback && (!auth || (pairing?.state && url.searchParams.get('state')===pairing.state)))) {
      await verify(req,res,url);return true;
    }
    expect(auth && config,503,'请先完成飞书登录配置');
    if (path===directoryPath) {
      if (req.headers.host!==new URL(config.origin).host) {
        res.writeHead(302,{Location:config.origin+directoryPath}).end();
        return true;
      }
      const actor=await authorize(req,['admin'],false);
      expect(!actor.id.startsWith('pwd_'),403,'请使用飞书管理员账号授权通讯录');
      const login=await auth.startLogin(null,actor.id);
      res.writeHead(302,{Location:login.url,'Set-Cookie':login.setCookie}).end();
    } else if (path===loginPath) {
      const reviewId=url.searchParams.get('review');
      expect(!reviewId || /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(reviewId),400,'审核单编号无效');
      if (req.headers.host!==new URL(config.origin).host) {
        res.writeHead(302,{Location:config.origin+loginPath+(reviewId?'?review='+reviewId:'')}).end();
      } else {
        if (reviewId && req.headers.cookie) {
          try {
            await auth.current(req.headers.cookie);
            res.writeHead(302,{Location:'/admin/#review/'+reviewId}).end();
            return true;
          } catch(e) { if (!(e instanceof HttpError && e.status===401)) throw e; }
        }
        const login=await auth.startLogin(reviewId || null);
        res.writeHead(302,{Location:login.url,'Set-Cookie':login.setCookie}).end();
      }
    } else {
      expect(req.headers.host===new URL(config.origin).host,403,'登录回调地址不匹配');
      if (url.searchParams.has('error')) {
        const directory=await auth.cancelDirectoryLogin(url.searchParams.get('state') || '',req.headers.cookie);
        res.writeHead(302,{Location:directory?'/admin/?directory=cancelled#settings/approval':'/admin/?login=cancelled'}).end();
      } else {
        const result=await auth.finishLogin({code:url.searchParams.get('code') || '',state:url.searchParams.get('state') || '',cookie:req.headers.cookie});
        const location=result.directoryAuthorized ? '/admin/#settings/approval' : result.reviewId ? '/admin/#review/'+result.reviewId : '/admin/';
        res.writeHead(302,{Location:location,'Set-Cookie':[...result.setCookie,await passwords.logout(req,originFor(req))]}).end();
      }
    }
    return true;
  }
  const members=async()=>auth ? auth.listMembers() : [];
  async function setMember(actor:Actor,body:Parameters<ReturnType<typeof createAuth>['setMember']>[1]) {
    expect(auth && !actor.id.startsWith('pwd_') && actor.tenant===config?.tenantKey,403,'请使用已绑定组织的飞书管理员账号管理成员');
    return auth.setMember(actor,body);
  }
  async function searchApprovalPeople(req:IncomingMessage,actor:Actor,params:URLSearchParams) {
    expect(auth && config && !actor.id.startsWith('pwd_') && actor.tenant===config.tenantKey,409,'请先连接飞书并使用所属企业的管理员账号登录');
    const results=await auth.searchPeople(req.headers.cookie,actor.id,params);
    await rememberApprovalCandidates(db,actor,results.items);
    return results;
  }
  // Server-side only. The browser receives the redacted settings() representation.
  const notificationConfig=()=>mode==='feishu' && config ? {
    appId:config.appId,appSecret:config.appSecret,tenantKey:config.tenantKey,origin:config.origin,
    verificationToken:config.verificationToken,encryptKey:config.encryptKey
  } : undefined;
  return {checkHost,handle,session,authorize,settings,configure,members,setMember,searchApprovalPeople,notificationConfig,
    loginPassword,listAccounts:passwords.list,saveAccount:passwords.save};
}
