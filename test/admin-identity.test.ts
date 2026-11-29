import test from 'node:test';
import assert from 'node:assert/strict';
import {IncomingMessage,ServerResponse} from 'node:http';
import {Socket} from 'node:net';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createAdminIdentity} from '../src/admin-identity.ts';
import {migrate} from '../src/db.ts';
import {testDb,bootstrapLogin,seedPasswordFixture} from './test-db.ts';

const localOrigin='http://127.0.0.1:3002';
function request(method='GET',headers:Record<string,string>={}) {
  const req=new IncomingMessage(new Socket());
  Object.defineProperty(req.socket,'remoteAddress',{value:'127.0.0.1'});
  req.method=method;
  req.headers={host:new URL(localOrigin).host,...headers};
  return req;
}
function responseFor(req:IncomingMessage) {
  const response=new ServerResponse(req);
  response.setHeader('Cache-Control','no-store');
  return response;
}
type Identity=Awaited<ReturnType<typeof createAdminIdentity>>;
async function signPassword(identity:Identity,body=bootstrapLogin,origin=localOrigin) {
  const req=request('POST',{host:new URL(origin).host,origin}),res=responseFor(req);
  await identity.loginPassword(req,res,body);
  const cookie=(res.getHeader('Set-Cookie') as string[])[0].split(';')[0];
  const next=request('GET',{host:new URL(origin).host,cookie});
  return {cookie,session:await identity.session(next,responseFor(next))};
}
test('生产域名在配置飞书前可用独立管理员登录，重复部署保留已设密码',async t=>{
  const {db,directory}=await fixture(t),publicOrigin='https://workbench.up.railway.app';
  const options={directory,localOrigin,publicOrigin,env:{APP_ORIGIN:publicOrigin}};
  await assert.rejects(createAdminIdentity(db,options),/ADMIN_INITIAL_PASSWORD/);
  const login={username:'admin',password:bootstrapLogin.password+'-hosted'};
  const identity=await createAdminIdentity(db,{...options,env:{...options.env,ADMIN_INITIAL_PASSWORD:login.password}});
  const {session,cookie}=await signPassword(identity,login,publicOrigin);
  assert.ok(session.canManage);assert.equal(session.loginUrl,null);
  assert.ok(cookie.startsWith('__Host-flow-password='));
  assert.equal(identity.settings().managedBy,'local');
  assert.equal(identity.settings().redirectUri,publicOrigin+'/admin/auth/callback');
  const headers={host:new URL(publicOrigin).host,cookie,origin:publicOrigin,'x-csrf-token':session.csrf!,'x-forwarded-proto':'https'};
  const req=request('POST',headers),actor=await identity.authorize(req,['admin'],true);
  await assert.rejects(identity.authorize(request('POST',{...headers,origin:'https://other.example'}),['admin'],true),{status:403});
  assert.throws(()=>identity.checkHost(request('GET',{'x-forwarded-host':headers.host})),{status:403});
  const next={appId:'cli_demo',tenantKey:'test-org',appSecret:'fixture',origin:publicOrigin};
  assert.equal((await identity.configure(next,actor,req,responseFor(req)) as any).verificationUrl,publicOrigin+'/admin/auth/verify');
  await assert.rejects(identity.configure({...next,origin:'https://other.example'},actor,req,responseFor(req)),{status:422});
  const updated={username:'admin',password:bootstrapLogin.password+'-rotated'};
  await identity.saveAccount(actor,actor.id,{password:updated.password});
  const reopened=await createAdminIdentity(db,options);
  await assert.rejects(signPassword(reopened,login,publicOrigin),{status:401});
  assert.ok((await signPassword(reopened,updated,publicOrigin)).session.canManage);
});
test('密码账号独立鉴权：首次本机登录、改密、管理角色、撤销会话及公网 HTTPS 登录',async t=>{
  const {db,directory}=await fixture(t);
  const webOrigin='https://console.example';
  const identity=await createAdminIdentity(db,{directory,localOrigin,env:{FEISHU_APP_ID:'cli_test',FEISHU_APP_SECRET:'test-secret',
    FEISHU_TENANT_KEY:'example-org',APP_ORIGIN:webOrigin}});
  const signin=request('POST',{origin:'https://untrusted.example'});
  await assert.rejects(identity.loginPassword(signin,responseFor(signin),bootstrapLogin),{status:403});
  await assert.rejects(signPassword(identity,bootstrapLogin,webOrigin),{status:401});
  const proxy=request('POST',{origin:localOrigin,'x-forwarded-proto':'https'});
  await assert.rejects(identity.loginPassword(proxy,responseFor(proxy),bootstrapLogin),{status:401});
  const {cookie,session}=await signPassword(identity);
  assert.equal(session.loginMethod,'password');assert.equal(session.tenant,'example-org');assert.equal(session.canManage,true);
  const adminReq=request('POST',{cookie,origin:localOrigin,'x-csrf-token':session.csrf!});
  const admin=await identity.authorize(adminReq,['admin'],true);
  assert.match(admin.id,/^pwd_/);
  await assert.rejects(identity.authorize(request('POST',{cookie,origin:localOrigin}),['admin'],true),{status:403});
  await assert.rejects(identity.searchApprovalPeople(adminReq,admin,new URLSearchParams({q:'test'})),{status:409});
  await assert.rejects(identity.saveAccount(admin,admin.id,{active:false}),{status:409});
  const editorLogin={username:'editor.test',password:'edit-me-123'};
  const editorAccount=await identity.saveAccount(admin,undefined,{...editorLogin,role:'editor'});
  assert.deepEqual(Object.keys(editorAccount).sort(),['active','id','role','username']);
  const {cookie:editorCookie,session:editorSession}=await signPassword(identity,editorLogin,webOrigin);
  assert.equal(editorSession.canManage,false);assert.equal(editorSession.canEdit,true);
  const editorReq=request('GET',{host:new URL(webOrigin).host,cookie:editorCookie});
  const editor=await identity.authorize(editorReq,['editor'],false);
  await assert.rejects(identity.saveAccount(editor,editor.id,{role:'admin'}),{status:403});
  await assert.rejects(identity.authorize(editorReq,['admin'],false),{status:403});
  await identity.saveAccount(admin,editor.id,{active:false,password:''});
  assert.equal((await identity.session(editorReq,responseFor(editorReq))).authenticated,false);
  await assert.rejects(signPassword(identity,editorLogin),{status:401});
  const replacement={username:'operations',password:'changed-credentials-for-test'};
  assert.equal((await identity.saveAccount(admin,admin.id,replacement)).requiresLogin,true);
  assert.equal((await identity.session(adminReq,responseFor(adminReq))).authenticated,false);
  await assert.rejects(signPassword(identity),{status:401});
  const fresh=await signPassword(identity,replacement,webOrigin);
  const exitReq=request('POST',{host:new URL(webOrigin).host,origin:webOrigin,cookie:fresh.cookie,'x-csrf-token':fresh.session.csrf!});
  await identity.handle(exitReq,responseFor(exitReq),new URL('/admin/api/logout',webOrigin));
  assert.equal((await identity.session(exitReq,responseFor(exitReq))).authenticated,false);
  assert.equal((await db.query('SELECT count(*)::int AS count FROM admin_password_accounts WHERE username=$1',['admin'])).rows[0].count,0);
});
async function fixture(t:import('node:test').TestContext) {
  const db=await testDb();
  const directory=await mkdtemp(join(tmpdir(),'flow-admin-auth-test-'));
  t.after(async()=>{await db.close();await rm(directory,{recursive:true,force:true});});
  await migrate(db);
  await seedPasswordFixture(db);
  return {db,directory};
}

test('本机设置切换真实 OAuth 协议、租户绑定、角色分离、退出及重启',async t=>{
  const {db,directory}=await fixture(t);
  const options={directory,localOrigin,env:{}};
  const inputs={appId:'cli_console',appSecret:'mock-app-secret',tenantKey:'org-A',origin:localOrigin,adminOpenId:'ou_owner',
    verificationToken:'test-verification-value',encryptKey:'test-encryption-value'};
  let loginId='ou_first_visitor';
  let tenant='org-A';
  let directoryDenied=false;
  const mock:typeof fetch=async(url,init)=>{
    if (String(url).endsWith('/oauth/token')) {
      const body=JSON.parse(String(init?.body));
      assert.equal(body.redirect_uri,localOrigin+'/admin/auth/callback');
      assert.equal(body.client_secret,inputs.appSecret);
      assert.equal(body.code_verifier.length,43);
      return Response.json({access_token:'test-token-'+loginId,expires_in:3600});
    }
    const id=new Headers(init?.headers).get('authorization')?.replace('Bearer test-token-','');
    if (String(url).includes('/search/v1/user?')) {
      assert.equal(id,'ou_owner');
      const query=new URL(String(url)).searchParams;
      assert.equal(query.get('query'),'陈');
      if (directoryDenied) return Response.json({code:99991672},{status:400});
      return Response.json({code:0,data:query.has('page_token') ? {users:[],has_more:false} :
        {users:[{open_id:'ou_new',name:'陈晓',mobile:'private'}],has_more:true,page_token:'next'}});
    }
    return Response.json({code:0,data:{open_id:id,name:'测试成员',tenant_key:tenant}});
  };
  const identity=await createAdminIdentity(db,{...options,transport:mock});
  const req=request(),res=new ServerResponse(req);
  assert.equal((await identity.session(req,res)).authenticated,false);
  assert.equal(res.getHeader('Set-Cookie'),undefined);
  const {session:local,cookie:localCookie}=await signPassword(identity);
  assert.equal(local.mode,'local');
  const localRequest=request('POST',{origin:localOrigin,cookie:localCookie,'x-csrf-token':local.csrf!});
  const actor=await identity.authorize(localRequest,['admin'],true);
  const setupRes=responseFor(localRequest);
  await assert.rejects(identity.configure({...inputs,origin:'http://other.example'},actor,localRequest,setupRes),{status:422});
  const concurrent=await Promise.allSettled([identity.configure(inputs,actor,localRequest,setupRes),
    identity.configure({...inputs,adminOpenId:'ou_wrong'},actor,localRequest,setupRes)]);
  assert.equal(concurrent.filter(r=>r.status==='fulfilled').length,1);
  assert.equal(identity.settings().mode,'local');
  const pairCookie=String(setupRes.getHeader('Set-Cookie')).split(';')[0];
  async function navigate(url:string,cookie:string) {
    const target=new URL(url,localOrigin);
    const req=request('GET',{cookie,host:target.host});
    req.url=target.pathname+target.search;
    const res=responseFor(req);
    assert.equal(await identity.handle(req,res,target),true);
    return res;
  }
  async function pairCallback() {
    const verify=await navigate('/admin/auth/verify',pairCookie);
    const begin=await navigate(String(verify.getHeader('Location')),pairCookie);
    const provider=new URL(String(begin.getHeader('Location')));
    const url=new URL(provider.searchParams.get('redirect_uri')!);
    url.searchParams.set('state',provider.searchParams.get('state')!);
    url.searchParams.set('code','setup-code');
    const oauthCookie=String(begin.getHeader('Set-Cookie')).split(';')[0];
    return navigate(url.href,oauthCookie);
  }
  await assert.rejects(navigate('/admin/auth/verify',''),{status:403});
  const denied=await pairCallback();
  assert.match(String(denied.getHeader('Location')),/setup=mismatch&cause=admin/);
  assert.equal(identity.settings().mode,'local');
  loginId='ou_owner';
  const verified=await pairCallback();
  const finishUrl=String(verified.getHeader('Location'));
  await assert.rejects(navigate(finishUrl,''),{status:403});
  assert.equal(identity.settings().mode,'local');
  await navigate(finishUrl,pairCookie);
  assert.equal((await identity.session(req,res)).authenticated,false);
  await assert.rejects(identity.authorize(localRequest,['admin'],true),{status:401});
  const metadata=identity.settings();
  assert.equal(metadata.redirectUri,localOrigin+'/admin/auth/callback');
  assert.equal(JSON.stringify(metadata).includes(inputs.appSecret),false);
  assert.equal(metadata.hasEncryptKey && metadata.hasVerificationToken,true);
  assert.equal(JSON.stringify(metadata).includes('test-encryption-value'),false);
  assert.equal(JSON.stringify(metadata).includes('test-verification-value'),false);
  async function signIn(id:string,reviewId=''){
    loginId=id;
    const startReq=request(),start=responseFor(startReq);
    await identity.handle(startReq,start,new URL('/admin/auth/login'+(reviewId?'?review='+reviewId:''),localOrigin));
    const location=new URL(String(start.getHeader('Location')));
    assert.equal(location.hostname,'accounts.feishu.cn');
    assert.equal(location.searchParams.get('code_challenge_method'),'S256');
    const finishUrl=new URL(metadata.redirectUri);
    finishUrl.searchParams.set('state',location.searchParams.get('state')!);
    finishUrl.searchParams.set('code','provider-code');
    const callbackReq=request('GET',{cookie:String(start.getHeader('Set-Cookie')).split(';')[0]});
    const finish=responseFor(callbackReq);
    await identity.handle(callbackReq,finish,finishUrl);
    assert.equal(finish.getHeader('Location'),reviewId?'/admin/#review/'+reviewId:'/admin/');
    return String((finish.getHeader('Set-Cookie') as string[])[0]).split(';')[0];
  }
  const visitorCookie=await signIn('ou_first_visitor');
  const visitor=request('GET',{cookie:visitorCookie});
  assert.equal((await identity.session(visitor,new ServerResponse(visitor))).canEdit,false);
  await assert.rejects(identity.authorize(visitor,['editor','admin'],false),{status:403});
  const adminId=(await identity.members()).find(v=>v.roles.includes('admin')).id;
  const reviewId='82709185-f001-4bf0-8fd2-9be21967d861';
  const ownerCookie=await signIn(adminId,reviewId);
  const existing=await navigate('/admin/auth/login?review='+reviewId,ownerCookie);
  assert.equal(existing.getHeader('Location'),'/admin/#review/'+reviewId);
  const owner=request('GET',{cookie:ownerCookie});
  const ownerData=await identity.session(owner,new ServerResponse(owner));
  assert.equal(ownerData.canManage,true);
  assert.equal(ownerData.displayName,'测试成员');
  const ownerWrite=request('POST',{origin:localOrigin,cookie:ownerCookie,'x-csrf-token':ownerData.csrf!});
  const admin=await identity.authorize(ownerWrite,['admin'],true);
  const results=await identity.searchApprovalPeople(owner,admin,new URLSearchParams({q:'陈'}));
  assert.deepEqual(results,{items:[{id:'ou_new',name:'陈晓'}],pageToken:'next'});
  assert.deepEqual(await identity.searchApprovalPeople(owner,admin,new URLSearchParams({q:'陈',pageToken:'next'})),{items:[],pageToken:null});
  await assert.rejects(identity.searchApprovalPeople(visitor,admin,new URLSearchParams({q:'陈'})),{status:403});
  directoryDenied=true;
  await assert.rejects(identity.searchApprovalPeople(owner,admin,new URLSearchParams({q:'陈'})),{status:428});
  const directoryAuth=await navigate('/admin/auth/directory',ownerCookie);
  const directoryUrl=new URL(String(directoryAuth.getHeader('Location')));
  assert.equal(directoryUrl.searchParams.get('scope'),'contact:user:search');
  const directoryCookie=String(directoryAuth.getHeader('Set-Cookie')).split(';')[0];
  const directoryCallback=await navigate(metadata.redirectUri+'?code=directory&state='+directoryUrl.searchParams.get('state'),directoryCookie);
  assert.equal(directoryCallback.getHeader('Location'),'/admin/#settings/approval');
  await assert.rejects(navigate('/admin/auth/directory',visitorCookie),{status:403});
  await identity.configure({...inputs,encryptKey:'updated-test-key',verificationToken:'',appSecret:''},admin,ownerWrite,responseFor(ownerWrite));
  assert.equal(identity.notificationConfig()?.encryptKey,'updated-test-key');
  assert.equal(identity.notificationConfig()?.verificationToken,inputs.verificationToken);
  await assert.rejects(identity.setMember(admin,{id:adminId,roles:[],active:false}),{status:409});
  await identity.setMember(admin,{id:'ou_first_visitor',roles:['editor'],active:true});
  assert.equal((await identity.authorize(visitor,['editor'],false)).id,'ou_first_visitor');
  await assert.rejects(identity.authorize(visitor,['admin'],false),{status:403});
  await assert.rejects(identity.configure({...inputs,tenantKey:'org-B'},admin,ownerWrite,responseFor(ownerWrite)),{status:409});
  await assert.rejects(identity.configure({...inputs,appId:'cli_different'},admin,ownerWrite,responseFor(ownerWrite)),{status:409});
  tenant='org-B';
  await assert.rejects(identity.session(owner,new ServerResponse(owner)),{status:403});
  tenant='org-A';
  await identity.handle(ownerWrite,new ServerResponse(ownerWrite),new URL('/admin/api/logout',localOrigin));
  assert.equal((await identity.session(owner,new ServerResponse(owner))).authenticated,false);
  const restarted=await createAdminIdentity(db,{...options,transport:mock});
  assert.equal(restarted.settings().mode,'feishu');
  assert.equal(restarted.notificationConfig()?.encryptKey,'updated-test-key');
  const lostCredentials=await createAdminIdentity(db,{...options,directory:join(directory,'other')});
  assert.equal(lostCredentials.settings().mode,'incomplete');
  await assert.rejects(lostCredentials.authorize(localRequest,['admin'],true),{status:503});
});

test('不完整环境配置不可进入本机编辑模式，独立 HTTPS 域名从自身发起授权',async t=>{
  const {db,directory}=await fixture(t);
  const options={directory,localOrigin,env:{FEISHU_APP_ID:'cli_test'}};
  const partial=await createAdminIdentity(db,options);
  const req=request();
  assert.equal((await partial.session(req,new ServerResponse(req))).mode,'incomplete');
  await assert.rejects(partial.authorize(req,[],false),{status:503});
  const identity=await createAdminIdentity(db,{...options,env:{...options.env,FEISHU_APP_SECRET:'mock',FEISHU_TENANT_KEY:'org-B',
    APP_ORIGIN:'https://flow.example'}});
  const start=new URL('/admin/auth/login',localOrigin),response=responseFor(req);
  await identity.handle(req,response,start);
  assert.equal(response.getHeader('Location'),'https://flow.example/admin/auth/login');
  assert.equal(response.getHeader('Set-Cookie'),undefined);
  const publicReq=request('GET',{host:'flow.example'}),publicRes=responseFor(publicReq);
  await identity.handle(publicReq,publicRes,start);
  assert.match(String(publicRes.getHeader('Set-Cookie')), /__Host-flow-admin-login=.*; Path=\/; Secure; HttpOnly; SameSite=Lax/);
  assert.throws(()=>identity.checkHost(request('GET',{host:'unknown.invalid'})),{status:403});
});

test('HTTPS 回调核验失败后可从本机修正，未指定 Open ID 时只授权实际完成配对的用户',async t=>{
  const {db,directory}=await fixture(t);
  const origin='https://console.example', verified='ou_verified';
  const transport:typeof fetch=async(url,init)=>{
    if(String(url).endsWith('/oauth/token')) {
      const body=JSON.parse(String(init?.body));
      if(body.client_secret!=='correct') return Response.json({error:'invalid_client'},{status:400});
      return Response.json({access_token:'mock',expires_in:3600});
    }
    return Response.json({code:0,data:{open_id:verified,tenant_key:'org-console'}});
  };
  const identity=await createAdminIdentity(db,{directory,localOrigin,env:{},transport});
  const {session,cookie:baseCookie}=await signPassword(identity);
  const headers={origin:localOrigin,cookie:baseCookie,'x-csrf-token':session.csrf!};
  const setup=request('POST',headers);
  const actor=await identity.authorize(setup,['admin'],true);
  async function step(url:string,cookie:string) {
    const to=new URL(url);
    const external=to.origin===origin;
    const req=request('GET',{host:to.host,cookie,...(external ? {'x-forwarded-proto':'https'} : {})});
    req.url=to.pathname+to.search;
    const res=responseFor(req);
    await identity.handle(req,res,to);
    return {next:String(res.getHeader('Location')),cookie:res.getHeader('Set-Cookie')};
  }
  const inputs={appId:'cli_verify',appSecret:'wrong',tenantKey:'org-console',origin};
  async function attempt(secret:string,pair?:string) {
    const req=request('POST',{...headers,cookie:baseCookie+(pair ? '; '+pair : '')});
    const res=responseFor(req);
    const configured=await identity.configure({...inputs,appSecret:secret},actor,req,res);
    assert.ok('verificationUrl' in configured);
    const cookie=String(res.getHeader('Set-Cookie')).split(';')[0];
    const local=await step(configured.verificationUrl,cookie);
    const start=await step(local.next,'');
    const callback=new URL(origin+'/admin/auth/callback');
    callback.search=new URLSearchParams({code:'mock',state:new URL(start.next).searchParams.get('state')!}).toString();
    return {cookie,result:await step(callback.href,String(start.cookie).split(';')[0])};
  }
  const failed=await attempt('wrong');
  assert.equal(failed.result.next,localOrigin+'/admin/?setup=failed#settings');
  assert.equal(identity.settings().mode,'local');
  const success=await attempt('correct',failed.cookie);
  assert.equal(identity.settings().mode,'local');
  const finish=await step(success.result.next,success.cookie);
  assert.equal(finish.next,origin+'/admin/');
  const verifiedSession=request('GET',{host:new URL(origin).host,cookie:String((success.result.cookie as string[])[0]).split(';')[0]});
  const owner=await identity.session(verifiedSession,responseFor(verifiedSession));
  assert.equal(owner.id,verified);
  assert.equal(owner.canManage,true);
});
