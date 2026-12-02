import {testDb} from './test-db.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import {createAuth} from '../src/auth.ts';
import {migrate} from '../src/db.ts';

test('OAuth binds the browser and a single-use state; protected writes require current identity, origin, CSRF and role', async t=>{
  const db=await testDb();
  t.after(()=>db.close());
  await migrate(db);
  const cfg={appId:'cli_test',appSecret:'test-only',tenantKey:'org-test',origin:'https://flow.example',redirectUri:'https://flow.example/api/auth/callback'};
  const previous=process.env.NODE_ENV;
  const localReader={...cfg,engineerReader:true,origin:'http://127.0.0.1:4199',redirectUri:'http://127.0.0.1:4199/api/engineer/auth/callback'};
  try {
    process.env.NODE_ENV='test';
    const loop=await createAuth(db,localReader).startLogin();
    assert.match(loop.setCookie,/^__Host-flow-engineer-login=.*; Path=\/; Secure; HttpOnly/);
    const unsuitable=[{...localReader,redirectUri:localReader.origin+'/other'}, {...localReader,origin:'http://reader.example',redirectUri:'http://reader.example/api/engineer/auth/callback'}];
    for(const config of unsuitable)await assert.rejects(createAuth(db,config).startLogin(),{status:503});
    process.env.NODE_ENV='production';
    await assert.rejects(createAuth(db,localReader).startLogin(),{status:503});
  } finally { if(previous===undefined)delete process.env.NODE_ENV;else process.env.NODE_ENV=previous; }
  const userToken='mock-provider-token';
  let org=cfg.tenantKey;
  let exchanges=0;
  const provider:typeof fetch=async (path,init)=>{
    if (String(path).endsWith('/oauth/token')) {
      const body=JSON.parse(String(init?.body));
      assert.equal(body.redirect_uri,cfg.redirectUri);
      assert.equal(body.code_verifier.length,43);
      exchanges++;
      return Response.json({access_token:userToken,expires_in:3600});
    }
    assert.equal(new Headers(init?.headers).get('Authorization'),'Bearer '+userToken);
    return Response.json({code:0,data:{tenant_key:org,open_id:'ou_test'}});
  };
  const auth=createAuth(db,cfg,provider);
  const login=await auth.startLogin();
  const state=new URL(login.url).searchParams.get('state')!;
  const input={code:'valid-test-code',state,cookie:login.setCookie.split(';')[0]};
  assert.match(login.setCookie,/Secure; HttpOnly; SameSite=Lax/);
  await assert.rejects(auth.finishLogin({...input,cookie:''}),{status:403});
  await assert.rejects(auth.finishLogin({...input,state:'x'.repeat(43)}),{status:403});
  assert.equal(exchanges,0);
  const {setCookie}=await auth.finishLogin(input);
  await assert.rejects(auth.finishLogin(input),{status:403});
  assert.equal(exchanges,1);
  const header=setCookie[0].split(';')[0];
  const actor=await auth.current(header);
  assert.deepEqual(actor.roles,['member']);
  await assert.rejects(auth.authorizeWrite(header,'https://unknown.example',actor.csrf),{status:403});
  await assert.rejects(auth.authorizeWrite(header,cfg.origin,undefined),{status:403});
  await assert.rejects(auth.authorizeWrite(header,cfg.origin,'wrong'),{status:403});
  await assert.rejects(auth.authorizeWrite(header,cfg.origin,actor.csrf,['admin']),{status:403});
  await db.query("UPDATE auth_members SET roles=ARRAY['member','admin'] WHERE open_id='ou_test'");
  const admin=await auth.authorizeWrite(header,cfg.origin,actor.csrf,['admin']);
  await auth.setMember(admin,{id:admin.id,roles:['reviewer'],active:true});
  assert.equal((await db.query("SELECT count(*)::int n FROM audit WHERE action='member.set'")).rows[0].n,1);
  await assert.rejects(auth.authorizeWrite(header,cfg.origin,actor.csrf,['admin']),{status:403});
  org='another-tenant';
  await assert.rejects(auth.current(header),{status:403});
  const other=await auth.startLogin();
  await assert.rejects(auth.finishLogin({code:'mock',state:new URL(other.url).searchParams.get('state')!,cookie:other.setCookie.split(';')[0]}),{status:403});
  org=cfg.tenantKey;
  await db.query("UPDATE auth_members SET active=false WHERE open_id='ou_test'");
  await assert.rejects(auth.current(header),{status:403});
  await auth.logout(header);
  await assert.rejects(auth.current(header),{status:401});
});
