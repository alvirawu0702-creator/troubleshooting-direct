import {testDb,testService} from './test-db.ts';
import test from 'node:test';
import sharp from 'sharp';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {randomUUID} from 'node:crypto';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {api} from '../src/api.ts';
import {migrate} from '../src/db.ts';
import {runOne} from '../src/jobs.ts';
import {jobHandler} from '../src/tasks.ts';
import type {AddressInfo} from 'node:net';
import type {FlowGraph} from '../src/graph.ts';

type Session={cookie:string;csrf:string};
test('HTTP import, frozen review, dual views, approval protection and withdrawal',async t=>{
  const db=await testDb();
  const dir=await mkdtemp(join(tmpdir(),'flow-http-'));
  const original:{[key:string]:string|undefined}={};
  for (const [key,value] of Object.entries({OBJECT_DIR:dir,S3_BUCKET:'',NODE_ENV:'test',FIELD_GUIDE_ENGINEER_ENABLED:'1',FIELD_GUIDE_ENGINEER_ORIGIN:'https://reader.example'})) {
    original[key]=process.env[key];
    process.env[key]=value;
  }
  t.after(async()=>{
    await db.close();
    await rm(dir,{recursive:true,force:true});
    for(const [key,value] of Object.entries(original)) {
      if(value===undefined) delete process.env[key]; else process.env[key]=value;
    }
  });
  await migrate(db);
  const cfg={origin:'https://flow.example',redirectUri:'https://flow.example/api/auth/callback',appId:'cli_test',
    appSecret:'test-secret',tenantKey:'company-test'};
  const provider:typeof fetch=async(path,init)=>{
    if (String(path)==='https://open.feishu.cn/open-apis/authen/v2/oauth/token')
      return Response.json({access_token:JSON.parse(String(init?.body)).code,expires_in:3600});
    assert.equal(String(path),'https://open.feishu.cn/open-apis/authen/v1/user_info');
    const id=new Headers(init?.headers).get('Authorization')!.slice(7);
    return Response.json({code:0,data:{open_id:id,tenant_key:cfg.tenantKey}});
  };
  const srv=api(db,cfg,provider);
  srv.listen(0,'127.0.0.1');
  await once(srv,'listening');
  t.after(()=>new Promise<void>((done,reject)=>srv.close(err=>err?reject(err):done())));
  const origin='http://127.0.0.1:'+(srv.address() as AddressInfo).port;
  async function login(id:string):Promise<Session> {
    const r=await fetch(origin+'/api/auth/login',{redirect:'manual'});
    assert.equal(r.status,302);
    const state=new URL(r.headers.get('location')!).searchParams.get('state');
    const callback=await fetch(origin+'/api/auth/callback?'+new URLSearchParams({code:id,state:state!}),{
      redirect:'manual',headers:{Cookie:r.headers.getSetCookie().map(v=>v.split(';')[0]).join('; ')}});
    assert.equal(callback.status,302);
    const cookie=callback.headers.getSetCookie()[0].split(';')[0];
    const me=await fetch(origin+'/api/auth/me',{headers:{Cookie:cookie}});
    assert.equal(me.status,200);
    const who=await me.json();
    assert.equal(who.id,id);
    return {cookie,csrf:who.csrf};
  }
  async function engineerLogin(id:string,target:string) {
    const res=await fetch(origin+'/api/engineer/auth/login?'+new URLSearchParams({returnTo:target}),{redirect:'manual'});
    assert.equal(res.status,302);
    const next=new URL(res.headers.get('location')!);
    assert.equal(next.searchParams.get('redirect_uri'),'https://reader.example/api/engineer/auth/callback');
    const callback=await fetch(origin+'/api/engineer/auth/callback?'+new URLSearchParams({code:id,state:next.searchParams.get('state')!}),
      {redirect:'manual',headers:{Cookie:res.headers.getSetCookie()[0].split(';')[0]}});
    assert.equal(callback.status,302);
    assert.equal(callback.headers.get('location'),target);
    const cookie=callback.headers.getSetCookie()[0].split(';')[0];
    const me=await fetch(origin+'/api/engineer/auth/me',{headers:{Cookie:cookie}});
    assert.equal(me.status,200);
    return {cookie,csrf:(await me.json()).csrf};
  }
  async function req(path:string,method='GET',body?:object,user?:Session,expected=200,overrides:Record<string,string>={}) {
    const headers:Record<string,string>={'Content-Type':'application/json',...overrides};
    if(user) Object.assign(headers,{Cookie:user.cookie,Origin:cfg.origin,'X-CSRF-Token':user.csrf},overrides);
    const r=await fetch(origin+path,{method,headers,body:body===undefined?undefined:JSON.stringify(body)});
    const value=await r.json();
    assert.equal(r.status,expected,method+' '+path+' '+JSON.stringify(value));
    assert.match(r.headers.get('cache-control')!,/no-store/);
    return value;
  }
  await db.query("INSERT INTO auth_members(tenant_key,open_id,roles) VALUES ($1,'ou_admin',ARRAY['admin','member'])",[cfg.tenantKey]);
  const admin=await login('ou_admin'),reviewer=await login('ou_reviewer'),member=await login('ou_member');
  await req('/api/members/ou_reviewer','PUT',{roles:['reviewer'],active:true},admin);
  const graph:FlowGraph=JSON.parse(await readFile(new URL('../samples/alarm-14.json',import.meta.url),'utf8'));
  graph.service=testService;
  graph.seriesCodes=['K135'];
  const image=await sharp({create:{width:2,height:2,channels:3,background:'#eee'}}).png().toBuffer();
  const asset=await req('/api/media','POST',{contentBase64:image.toString('base64'),filename:'sample.png',alt:'测试图',rights:'测试',audience:'internal'},admin);
  graph.steps.find(s=>s.actor==='professional')!.media=[{assetId:asset.id,alt:'测试图',required:false,kind:'image'}];
  const f=await req('/api/flows','POST',{slug:'test-14',service:graph.service},admin);
  const raw='私有验收用的原文片段，仅限后台对照';
  const imp=await req('/api/knowledge/imports','POST',{kind:'text',title:'模拟观察',content:raw},admin);
  assert.equal(await runOne(db,jobHandler(db)),true);
  assert.equal((await req('/api/knowledge/imports/'+imp.id,'GET',undefined,admin)).state,'ready');
  const draft=await req('/api/flows/'+f.id+'/drafts','POST',{sourceId:imp.id,graph},admin);
  await req('/api/drafts/'+draft.id,'GET',undefined,member,403);
  await req('/api/public/releases/'+draft.id,'GET',undefined,undefined,404);
  const rev=await req('/api/drafts/'+draft.id+'/reviews','POST',{revision:draft.revision,reviewers:['ou_reviewer']},admin);
  const decisionPath='/api/reviews/'+rev.id+'/decisions',decision={decision:'approved',revision:rev.revision};
  const frozen=await req('/api/reviews/'+rev.id,'GET',undefined,reviewer);
  assert.ok(JSON.stringify(frozen.sourceBlocks).includes(raw));
  await req('/api/reviews/'+rev.id,'GET',undefined,member,403);
  const invalidHeaders:Record<string,string>[]=[{'X-CSRF-Token':''},{'X-CSRF-Token':'wrong'},{Origin:'https://other.example'}];
  for(const invalid of invalidHeaders) {
    await req(decisionPath,'POST',decision,reviewer,403,invalid);
  }
  await req(decisionPath,'POST',decision,admin,403);
  assert.equal((await req('/api/reviews/'+rev.id,'GET',undefined,reviewer)).state,'pending');
  assert.equal((await db.query("SELECT count(*)::int n FROM job WHERE kind='publish'")).rows[0].n,0);
  await req(decisionPath,'POST',decision,reviewer);
  await req(decisionPath,'POST',decision,reviewer);
  const run=jobHandler(db);
  let notices=0;
  while(await runOne(db,async job=>{
    if(job.kind==='notify'){notices++;assert.equal(job.payload.recipient,'ou_reviewer');return {delivered:true};}
    return run(job);
  })) { /* drain eligible tasks */ }
  assert.equal(notices,1);
  const {releaseId}=await req('/api/public/flows/test-14');
  const catalog='/api/public/series/K135/flows';
  assert.deepEqual(await req(catalog),{seriesCode:'K135',language:'en',flows:[]});
  assert.deepEqual((await req(catalog+'?lang=zh')).flows,[{slug:'test-14',releaseId,title:graph.title,language:'zh'}]);
  await req(catalog+'?lang=fr','GET',undefined,undefined,422);
  const publicPath='/api/public/releases/'+releaseId;
  const summary=await req(publicPath);
  assert.equal(summary.releaseId,releaseId);
  assert.equal(summary.steps,undefined);
  const last=graph.steps.find(s=>s.actor==='professional')!;
  assert.ok(last);
  assert.ok(!JSON.stringify(summary).includes(last.body));
  assert.ok(!JSON.stringify(summary).includes(raw));
  await req('/api/internal/flows/test-14','GET',undefined,undefined,401);
  const path='/api/internal/releases/'+releaseId+'/engineer-view?slug=test-14';
  const media='/api/internal/releases/'+releaseId+'/media/'+asset.id+'?slug=test-14';
  const target='/compact/?slug=test-14&releaseId='+releaseId+'&lang=zh';
  const challenge=await fetch(origin+'/api/engineer/auth/login?'+new URLSearchParams({returnTo:target+'&unused=discard'}),{redirect:'manual'});
  const cancelState=new URL(challenge.headers.get('location')!).searchParams.get('state')!;
  const cancelCookie=challenge.headers.getSetCookie()[0].split(';')[0];
  const cancelled=await fetch(origin+'/api/engineer/auth/callback?'+new URLSearchParams({error:'access_denied',state:cancelState}),
    {redirect:'manual',headers:{Cookie:cancelCookie}});
  assert.equal(cancelled.status,302);
  assert.equal(cancelled.headers.get('location'),target+'&auth=cancelled');
  await req('/api/engineer/auth/callback?'+new URLSearchParams({error:'access_denied',state:cancelState}),'GET',undefined,undefined,403,{Cookie:cancelCookie});
  const eng=await engineerLogin('ou_member',target);
  await req(path,'GET',undefined,member,401);
  await req('/api/internal/flows/test-14','GET',undefined,eng,403);
  await req(media,'GET',undefined,eng,403);
  await req('/api/members/ou_member/engineer-grant','PUT',{enabled:true,storeId:'alpha'},member,403);
  await req('/api/members/ou_member/engineer-grant','PUT',{enabled:true,storeId:'alpha'},admin);
  const internal=await req(path,'GET',undefined,eng);
  assert.equal(internal.slug,'test-14');
  assert.equal(internal.flowId,f.id);
  assert.equal(internal.graph.steps.length,graph.steps.length);
  assert.equal(internal.graph.steps.flatMap((s:any)=>s.actions).length,graph.steps.flatMap(s=>s.actions).length);
  assert.ok(!JSON.stringify(internal.graph).includes('"evidence"'));
  assert.ok(!JSON.stringify(internal.graph).includes('"editor"'));
  await req(path.replace('test-14','other'),'GET',undefined,eng,404);
  await req(path.split('?')[0],'GET',undefined,eng,404);
  const mediaRes=await fetch(origin+media,{headers:{Cookie:eng.cookie}});
  assert.equal(mediaRes.status,200);
  assert.ok((await mediaRes.arrayBuffer()).byteLength>0);
  await req(media.replace(asset.id,'missing'),'GET',undefined,eng,404);
  await req(media.replace('test-14','other'),'GET',undefined,eng,404);
  await req('/api/auth/me','GET',undefined,{...eng,cookie:eng.cookie.replace('flow-engineer-','flow-')},401);
  await req(path,'GET',undefined,{...admin,cookie:admin.cookie.replace('flow-','flow-engineer-')},401);
  await req('/api/engineer/auth/login?returnTo=https%3A%2F%2Fother.example','GET',undefined,undefined,422);
  await db.query('UPDATE review SET tenant_key=$1 WHERE id=$2',['another-tenant',rev.id]);
  await req(path,'GET',undefined,eng,404);
  await db.query('UPDATE review SET tenant_key=$1 WHERE id=$2',[cfg.tenantKey,rev.id]);
  const nextGraph={...graph,customTitle:true,title:'第二版',steps:graph.steps.map((s,i)=>i===0?{...s,body:'第二版测试正文'}:s)};
  const nextDraft=await req('/api/flows/'+f.id+'/drafts','POST',{sourceId:imp.id,graph:nextGraph},admin);
  const published=await req('/api/drafts/'+nextDraft.id+'/publish','POST',{revision:nextDraft.revision},admin);
  assert.notEqual(published.releaseId,releaseId);
  assert.equal((await req(path,'GET',undefined,eng)).graph.steps[0].body,graph.steps[0].body);
  assert.equal((await req(path.replace(releaseId,published.releaseId),'GET',undefined,eng)).graph.steps[0].body,'第二版测试正文');
  await db.query('UPDATE flow SET active_release_id=NULL WHERE id=$1',[f.id]);
  assert.equal((await req(path,'GET',undefined,eng)).releaseId,releaseId);
  await req('/api/internal/flows/test-14','GET',undefined,eng,404);
  await db.query('UPDATE flow SET active_release_id=$1 WHERE id=$2',[releaseId,f.id]);
  assert.deepEqual(await req('/api/internal/flows/test-14','GET',undefined,eng),internal);
  assert.equal((await db.query("SELECT count(*)::int n FROM audit WHERE action='engineer.store' AND resource='alpha'")).rows[0].n,1);
  await req('/api/engineer-stores/alpha','PUT',{enabled:false},admin);
  await req('/api/members/ou_member/engineer-grant','PUT',{enabled:true,storeId:'alpha'},admin);
  for(const item of [path,media,'/api/internal/flows/test-14'])await req(item,'GET',undefined,eng,403);
  await req('/api/engineer-stores/alpha','PUT',{enabled:true},admin);
  assert.equal((await req(path,'GET',undefined,eng)).releaseId,releaseId);
  process.env.FIELD_GUIDE_ENGINEER_ENABLED='0';
  for(const item of [path,media,'/api/internal/flows/test-14'])await req(item,'GET',undefined,eng,404);
  process.env.FIELD_GUIDE_ENGINEER_ENABLED='1';
  assert.equal(internal.releaseId,releaseId);
  assert.ok(internal.graph.steps.some((s:any)=>s.id===last.id));
  const start=await req(publicPath+'/steps/resolve','POST',{answers:[]});
  assert.equal(start.stepId,graph.entry);
  const event={event_id:randomUUID(),visitor_id:randomUUID(),session_id:randomUUID(),time:new Date().toISOString(),
    name:'step_view',flow_id:f.id,release_id:releaseId,step_id:start.stepId,answers:[]};
  assert.equal((await req('/api/events','POST',{events:[event]},member)).accepted,1);
  for (const traffic of ['preview','review','internal','test']) {
    assert.equal((await req('/api/events','POST',{events:[{...event,event_id:randomUUID()}],traffic},member)).excluded,1);
  }
  const next=await req(publicPath+'/steps/resolve','POST',{answers:[{stepId:'switch',actionId:'switch-unknown'}]});
  assert.equal(next.kind,'stop');
  const professionalPath=[{stepId:'switch',actionId:'switch-yes'},{stepId:'model',actionId:'model-unknown'},{stepId:'panel',actionId:'panel-alarm'}];
  const professional=await req(publicPath+'/steps/resolve','POST',{answers:professionalPath});
  assert.equal(professional.professionalRisk,true);
  assert.equal(professional.body,last.body);
  assert.equal(professional.evidence,undefined);
  const service=await req(publicPath+'/steps/resolve','POST',{answers:[...professionalPath,{stepId:last.id,actionId:'internal-service'}]});
  assert.equal(service.stepId,'support');
  await req(publicPath+'/steps/resolve','POST',{answers:[{stepId:last.id,actionId:'service-ticket'}]},undefined,422);
  await db.query('UPDATE flow SET disabled=true WHERE id=$1',[f.id]);
  await req('/api/public/flows/test-14','GET',undefined,undefined,404);
  await req(publicPath,'GET',undefined,undefined,404);
  await req(publicPath+'/steps/resolve','POST',{answers:[]},undefined,404);
  await req(publicPath+'/media/asset','POST',{answers:[]},undefined,404);
  await req('/api/events','POST',{events:[{...event,event_id:randomUUID()}]},undefined,404);
  for(const resource of [path,media,'/api/internal/flows/test-14'])await req(resource,'GET',undefined,eng,404);
  await db.query('UPDATE flow SET disabled=false WHERE id=$1',[f.id]);
  assert.equal((await req(publicPath)).releaseId,releaseId);
  const active=(await req('/api/flows','GET',undefined,admin))[0];
  const withdraw={expectedActiveId:releaseId,epoch:active.epoch,releaseId,reason:'测试撤回'};
  await req('/api/flows/'+f.id+'/withdraw','POST',withdraw,admin,403,{'X-CSRF-Token':''});
  assert.equal((await db.query("SELECT count(*)::int n FROM job WHERE kind='purge'")).rows[0].n,0);
  await req('/api/flows/'+f.id+'/withdraw','POST',withdraw,admin);
  assert.equal((await req(publicPath,'GET',undefined,undefined,410)).details.service.ticket,graph.service.ticket);
  await req(publicPath+'/steps/resolve','POST',{answers:[]},undefined,410);
  await req('/api/public/flows/test-14','GET',undefined,undefined,503);
  await req(path,'GET',undefined,eng,410);
  await req(media,'GET',undefined,eng,410);
  await req('/api/engineer/auth/logout','POST',{},eng,403);
  await req('/api/engineer/auth/logout','POST',{},eng,200,{Origin:'https://reader.example'});
  await req(path,'GET',undefined,eng,401);
  const second=await engineerLogin('ou_member',target);
  await req('/api/members/ou_member/engineer-grant','PUT',{enabled:false},admin);
  await req(path,'GET',undefined,second,401);
  const unqualified=await engineerLogin('ou_member',target);
  await req(path,'GET',undefined,unqualified,403);
  await req(media,'GET',undefined,unqualified,403);
  assert.ok((await req('/api/auth/me','GET',undefined,member)).id);
});
