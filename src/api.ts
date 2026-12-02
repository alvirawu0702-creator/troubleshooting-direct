import {engineerReturnPath, readEngineerResource, setEngineerGrant, setEngineerStore} from './engineer-reader.ts';
import {inheritedTitleJoin} from './flow-title.ts';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { randomUUID, timingSafeEqual, createHash } from 'node:crypto';
import type { Db } from './db.ts';
import { createAuth, type AuthConfig, type Principal } from './auth.ts';
import { ingestEvents, report } from './analytics.ts';
import { preflight } from './graph.ts';
import { HttpError, expect } from './errors.ts';
import { createDraft, saveDraft, configureFlow, publishDirectly, submitConfiguredReview, requirePlayableGraph, decide, changeRelease, readable, resolveGraph, one } from './flows.ts';
import { createImport, getImport, listImports, setPolicy, queueModel, readBlocks, readOriginal } from './intake.ts';
import { createMedia, readMedia } from './media.ts';
import { retryJob } from './jobs.ts';
import {seriesCatalog,listSeriesFlows} from './field-guide-series.ts';

type Ctx={req:IncomingMessage,res:ServerResponse,p:Record<string,string>,url:URL,actor:Principal,body:any};
type Route={pattern:string,method:string,access:'public'|'read'|'write',roles:string[],run:(ctx:Ctx)=>any};
const editing=['admin','editor'], reviewing=['admin','reviewer'], admin=['admin'];

async function readBody(req:IncomingMessage,limit:number) {
  expect(req.headers['content-type']?.split(';')[0].trim().toLowerCase()==='application/json',415,'请求需要 application/json');
  expect(Number(req.headers['content-length']??0)<=limit,413,'请求过大');
  const chunks:Buffer[]=[];
  let size=0;
  for await (const chunk of req) {
    size+=chunk.length;
    expect(size<=limit,413,'请求过大');
    chunks.push(Buffer.from(chunk));
  }
  let result;
  try { result=JSON.parse(Buffer.concat(chunks).toString('utf8')); }
  catch { throw new HttpError(400,'无效 JSON'); }
  expect(result && typeof result==='object' && !Array.isArray(result),422,'请求体必须是对象');
  return result;
}
function eventSource(req:IncomingMessage) {
  const configured=process.env.FIELD_GUIDE_ANALYTICS_PROXY_KEY;
  const presented=req.headers['x-field-guide-proxy-key'],client=req.headers['x-field-guide-client'];
  if(configured && typeof presented==='string' && typeof client==='string' && /^[a-f0-9]{64}$/.test(client)) {
    const hash=(s:string)=>createHash('sha256').update(s).digest();
    if(timingSafeEqual(hash(configured),hash(presented))) return 'field-guide/'+client;
  }
  return req.socket.remoteAddress ?? 'unknown';
}
function binary(res:ServerResponse,bytes:Buffer,mime:string) {
  res.setHeader('Content-Type',mime);
  res.setHeader('Content-Length',bytes.length);
  res.end(bytes);
}
export function api(db:Db,config:AuthConfig,transport?:typeof fetch) {
  const auth=createAuth(db,config,transport);
  const engineerOrigin=process.env.FIELD_GUIDE_ENGINEER_ORIGIN || '';
  const engineerAuth=createAuth(db,{...config,adminConsole:false,engineerReader:true,
    origin:engineerOrigin,redirectUri:engineerOrigin+'/api/engineer/auth/callback'},transport);
  const routes:Route[]=[];
  const route=(method:string,pattern:string,access:Route['access'],roles:string[],run:Route['run'])=>routes.push({method,pattern,access,roles,run});
  const get=(path:string,roles:string[],run:Route['run'])=>route('GET',path,'read',roles,run);
  const write=(method:string,path:string,roles:string[],run:Route['run'])=>route(method,path,'write',roles,run);
  const pub=(method:string,path:string,run:Route['run'])=>route(method,path,'public',[],run);
  get('/api/series',editing,()=>seriesCatalog);
  pub('GET','/api/public/series/:code/flows',({p,url})=>listSeriesFlows(db,p.code,url.searchParams.get('lang') ?? 'en'));
  const reviewFor=async (id:string,actor:Principal)=>{
    const {knowledge_title,...r}=await one(db,`SELECT r.*,n.title AS knowledge_title FROM review r
      ${inheritedTitleJoin('r')} WHERE r.id=$1 AND r.tenant_key=$2`,[id,config.tenantKey]);
    expect(editing.some(v=>actor.roles.includes(v)) || (actor.roles.includes('reviewer') && r.reviewers.includes(actor.id)),403,'无权读取本次审核');
    if(knowledge_title!=null)r.graph={...r.graph,title:knowledge_title};
    return r;
  };
  const draftFor=async (id:string)=>{
    const {knowledge_title,...d}=await one(db,`SELECT d.*,n.title AS knowledge_title FROM draft d
      ${inheritedTitleJoin('d')} WHERE d.id=$1`,[id]);
    if(knowledge_title!=null)d.graph={...d.graph,title:knowledge_title};
    return d;
  };
  const preview=async (graph:any,sourceId:string,answers:any)=>{
    const issues=preflight(graph,await readBlocks(db,sourceId));
    if (issues.length) throw new HttpError(422,'请先处理流程预检问题',issues);
    return resolveGraph(db,graph,answers);
  };
  const downloadOriginal=async (id:string,res:ServerResponse)=>{
    const original=await readOriginal(db,id);
    res.setHeader('Content-Disposition',"attachment; filename*=UTF-8''"+encodeURIComponent(original.filename).replace(/'/g,'%27'));
    binary(res,original.bytes,original.mime);
  };
  pub('GET','/health',async ()=>{await db.query('SELECT 1');return {status:'ok'};});
  pub('GET','/api/auth/login',async ({res,url})=>{
    const login=await auth.startLogin();
    const rid=url.searchParams.get('review') ?? '';
    res.setHeader('Set-Cookie',[login.setCookie,'__Host-flow-return='+(/^[a-f\d-]{36}$/.test(rid)?rid:'')+'; Path=/; Max-Age=600; HttpOnly; Secure; SameSite=Lax']);
    res.writeHead(302,{Location:login.url});res.end();
  });
  pub('GET','/api/auth/callback',async ({req,res,url})=>{
    const login=await auth.finishLogin({cookie:req.headers.cookie,state:url.searchParams.get('state')??'',code:url.searchParams.get('code')??''});
    const rid=req.headers.cookie?.match(/(?:^|;\s*)__Host-flow-return=([a-f\d-]{36})(?:;|$)/)?.[1];
    res.setHeader('Set-Cookie',[...login.setCookie,'__Host-flow-return=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Lax']);
    res.writeHead(302,{Location:rid?'/api/reviews/'+rid:'/api/auth/me'});res.end();
  });
  pub('GET','/api/engineer/auth/login',async ({res,url})=>{
    const target=engineerReturnPath(url.searchParams.get('returnTo'));
    const login=await engineerAuth.startLogin(null,null,target);
    res.setHeader('Set-Cookie',login.setCookie);
    res.writeHead(302,{Location:login.url});res.end();
  });
  pub('GET','/api/engineer/auth/callback',async ({req,res,url})=>{
    const state=url.searchParams.get('state') || '';
    if(url.searchParams.has('error') && !url.searchParams.has('code')) {
      const cancelled=await engineerAuth.cancelEngineerLogin(state,req.headers.cookie);
      res.setHeader('Set-Cookie',cancelled.setCookie);
      res.writeHead(302,{Location:engineerReturnPath(cancelled.returnPath)+'&auth=cancelled'});res.end();return;
    }
    const login=await engineerAuth.finishLogin({state,code:url.searchParams.get('code') || '',cookie:req.headers.cookie});
    res.setHeader('Set-Cookie',login.setCookie);
    res.writeHead(302,{Location:engineerReturnPath(login.returnPath)});res.end();
  });
  pub('GET','/api/engineer/auth/me',async ({req})=>{
    const {id,csrf}=await engineerAuth.current(req.headers.cookie);return {id,csrf};
  });
  pub('POST','/api/engineer/auth/logout',async ({req,res})=>{
    await engineerAuth.authorizeWrite(req.headers.cookie,req.headers.origin,req.headers['x-csrf-token']);
    const logout=await engineerAuth.logout(req.headers.cookie);res.setHeader('Set-Cookie',logout.setCookie);
    return {signedOut:true};
  });
  get('/api/auth/me',[],({actor})=>actor);
  write('POST','/api/auth/logout',[],async ({req,res})=>{const r=await auth.logout(req.headers.cookie);res.setHeader('Set-Cookie',r.setCookie);return {signedOut:true};});
  get('/api/reviewers',editing,async ()=>(await db.query("SELECT open_id AS id FROM auth_members WHERE active AND tenant_key=$1 AND roles && ARRAY['reviewer','admin']::text[] ORDER BY open_id",[config.tenantKey])).rows);
  get('/api/members',admin,()=>auth.listMembers());
  write('PUT','/api/members/:id',admin,({actor,body,p})=>auth.setMember(actor,{...body,id:p.id}));
  write('PUT','/api/members/:id/engineer-grant',admin,({actor,p,body})=>setEngineerGrant(db,config.tenantKey,actor.id,p.id,body.enabled,body.storeId));
  write('PUT','/api/engineer-stores/:id',admin,({actor,p,body})=>setEngineerStore(db,config.tenantKey,actor.id,p.id,body.enabled));
  get('/api/flows',editing,async ()=> (await db.query(`SELECT f.*,COALESCE(n.title,r.summary->>'title') AS title
    FROM flow f LEFT JOIN flow_release r ON r.id=f.active_release_id ${inheritedTitleJoin('r','f.id')} ORDER BY f.slug`)).rows);
  write('POST','/api/flows',admin,({actor,body})=>configureFlow(db,actor.id,body,config.tenantKey));
  write('PATCH','/api/flows/:id',admin,({actor,body,p})=>configureFlow(db,actor.id,body,config.tenantKey,p.id));
  get('/api/flows/:id/releases',editing,async ({p})=>(await db.query('SELECT id,review_id,previous_id,created_at,withdrawn_at,reason FROM flow_release WHERE flow_id=$1 ORDER BY created_at DESC',[p.id])).rows);
  get('/api/flows/:id/drafts',editing,async ({p})=>(await db.query('SELECT id,source_id,owner_id,revision,state FROM draft WHERE flow_id=$1 ORDER BY id',[p.id])).rows);
  write('POST','/api/flows/:id/drafts',editing,({p,actor,body})=>createDraft(db,actor.id,p.id,body,config.tenantKey));
  get('/api/drafts/:id',editing,({p})=>draftFor(p.id));
  write('PATCH','/api/drafts/:id',editing,({p,body,actor})=>saveDraft(db,p.id,body,actor.id,config.tenantKey));
  write('POST','/api/drafts/:id/preview',editing,async ({p,body})=>{
    const d=await draftFor(p.id);return preview(d.graph,d.source_id,body.answers);
  });
  write('POST','/api/drafts/:id/reviews',editing,({actor,body,p})=>submitConfiguredReview(db,p.id,actor.id,config.tenantKey,body.revision,undefined,body.reviewers));
  write('POST','/api/drafts/:id/publish',editing,({actor,body,p})=>publishDirectly(db,p.id,actor.id,config.tenantKey,body.revision));
  get('/api/reviews/:id',[],async ({p,actor})=>{
    const r=await reviewFor(p.id,actor);return {...r,sourceBlocks:await readBlocks(db,r.source_id)};
  });
  get('/api/reviews/:id/original',[],async ({p,actor,res})=>{
    const r=await reviewFor(p.id,actor); await downloadOriginal(r.source_id,res);
  });
  write('POST','/api/reviews/:id/preview',[],async ({p,actor,body})=>{
    const r=await reviewFor(p.id,actor);
    requirePlayableGraph(r.graph);
    return resolveGraph(db,r.graph,body.answers);
  });
  get('/api/reviews/:id/media/:asset',[],async ({p,actor,res})=>{
    const r=await reviewFor(p.id,actor);
    expect(r.graph.steps.some((s:any)=>s.media?.some((m:any)=>m.assetId===p.asset)),404,'快照未引用此素材');
    const m=await readMedia(db,p.asset,false);binary(res,m.bytes,m.mime);
  });
  write('POST','/api/reviews/:id/decisions',reviewing,({p,actor,body})=>decide(db,p.id,actor.id,body,config.tenantKey));
  write('POST','/api/reviews/:id/cancel',admin,({p,actor,body})=>decide(db,p.id,actor.id,body,config.tenantKey,true));
  for(const action of ['offline','rollback','withdraw'] as const)
    write('POST','/api/flows/:id/'+action,admin,({p,actor,body})=>changeRelease(db,actor.id,p.id,action,body,config.tenantKey));
  pub('GET','/api/public/flows/:slug',async ({p})=>{
    const f=await one(db,'SELECT id,active_release_id,service_links FROM flow WHERE slug=$1 AND NOT disabled',[p.slug]);
    if (!f.active_release_id) throw new HttpError(503,'此排障流暂不可用',{service:f.service_links});
    return {flowId:f.id,releaseId:f.active_release_id};
  });
  pub('GET','/api/public/releases/:id',async ({p})=>{const r=await readable(db,p.id);return {flowId:r.flow_id,releaseId:r.id,...r.summary};});
  pub('POST','/api/public/releases/:id/steps/resolve',({p,body})=>db.tx(async tx=>{
    const r=await readable(tx,p.id,true);return {releaseId:r.id,...await resolveGraph(tx,r.graph,body.answers)};
  }));
  pub('POST','/api/public/releases/:id/media/:asset',async ({p,res,body})=>{
    const m=await db.tx(async tx=>{
      const r=await readable(tx,p.id,true);
      const view=await resolveGraph(tx,r.graph,body.answers);
      expect(view.media.some(m=>m.assetId===p.asset),404,'当前路径无法读取该素材');
      return readMedia(tx,p.asset,true);
    });
    binary(res,m.bytes,m.mime);
  });
  const engineerRead=(req:IncomingMessage,input:{slug?:string;releaseId?:string;asset?:string})=>
    engineerAuth.current(req.headers.cookie).then(actor=>readEngineerResource(db,config.tenantKey,actor,input));
  pub('GET','/api/internal/flows/:slug',async ({p,req})=>
    (await engineerRead(req,{slug:p.slug})).view);
  pub('GET','/api/internal/releases/:id/engineer-view',async ({p,url,req})=>
    (await engineerRead(req,{releaseId:p.id,slug:url.searchParams.get('slug') ?? ''})).view);
  pub('GET','/api/internal/releases/:id/media/:asset',async ({p,url,req,res})=>{
    const {media}=await engineerRead(req,{releaseId:p.id,slug:url.searchParams.get('slug') ?? undefined,asset:p.asset});
    binary(res,media!.bytes,media!.mime);
  });
  pub('POST','/api/events',({req,body})=>ingestEvents(db,body,{
    clientKey:eventSource(req),
    loadRelease:async id=>{const r=await readable(db,id);return {flowId:r.flow_id,graph:r.graph};},
    resolve:(graph,answers)=>resolveGraph(db,graph,answers)
  }));
  get('/api/reports',editing,({url})=>report(db,{from:url.searchParams.get('from')??'',to:url.searchParams.get('to')??'',flowId:url.searchParams.get('flowId')??undefined,releaseId:url.searchParams.get('releaseId')??undefined}));
  write('POST','/api/knowledge/imports',editing,({actor,body})=>createImport(db,actor.id,body));
  get('/api/knowledge/imports',editing,()=>listImports(db));
  get('/api/knowledge/imports/:id',editing,({p})=>getImport(db,p.id));
  get('/api/knowledge/imports/:id/original',editing,({p,res})=>downloadOriginal(p.id,res));
  write('PUT','/api/knowledge/imports/:id/policy',admin,({p,actor,body})=>setPolicy(db,p.id,actor.id,body,config.tenantKey));
  write('POST','/api/knowledge/imports/:id/generations',editing,({p,actor,body})=>queueModel(db,p.id,actor.id,body));
  write('POST','/api/media',editing,({actor,body})=>createMedia(db,actor.id,body));
  get('/api/media/:id',editing,async ({p,res})=>{const m=await readMedia(db,p.id,false);binary(res,m.bytes,m.mime);});
  get('/api/jobs',admin,async ()=>(await db.query('SELECT id,kind,state,attempts,last_error,available_at,result FROM job ORDER BY available_at DESC LIMIT 500')).rows);
  write('POST','/api/jobs/:id/retry',admin,({p,actor})=>retryJob(db,p.id,actor.id,config.tenantKey));
  get('/api/audit',admin,async ()=>(await db.query('SELECT * FROM audit ORDER BY id DESC LIMIT 500')).rows);

  const compiled=routes.map(r=>({...r,segments:r.pattern.split('/')}));
  return createServer({requestTimeout:30000,headersTimeout:10000},async (req,res)=>{
    const requestId=randomUUID();
    const start=performance.now();
    let routeName='unmatched';
    if (process.env.REQUEST_LOG==='1') res.once('finish',()=>console.log(JSON.stringify({
      requestId,method:req.method,route:routeName,status:res.statusCode,elapsedMs:Math.round(performance.now()-start)
    })));
    res.setHeader('X-Request-Id',requestId);
    res.setHeader('Cache-Control','private, no-store');
    res.setHeader('X-Content-Type-Options','nosniff');
    res.setHeader('Referrer-Policy','no-referrer');
    res.setHeader('Content-Type','application/json; charset=utf-8');
    try {
      const url=new URL(req.url??'/','http://localhost');
      const segments=url.pathname.split('/');
      const r=compiled.find(r=>r.method===req.method && r.segments.length===segments.length && r.segments.every((s,i)=>s.startsWith(':')?!!segments[i]:s===segments[i]));
      expect(r,404,'接口不存在');
      routeName=r.pattern;
      if((r.pattern.startsWith('/api/engineer/') && r.pattern!=='/api/engineer/auth/logout') || r.pattern.startsWith('/api/internal/'))
        expect(process.env.FIELD_GUIDE_ENGINEER_ENABLED==='1',404,'精简版暂未开放');
      const params:Record<string,string>={};
      for(const [i,s] of r.segments.entries()) if(s.startsWith(':')) params[s.slice(1)]=segments[i];
      let actor:Principal={id:'',roles:[],csrf:''};
      if(r.access==='write') actor=await auth.authorizeWrite(req.headers.cookie,req.headers.origin,req.headers['x-csrf-token'],r.roles);
      if(r.access==='read') {
        actor=await auth.current(req.headers.cookie);
        expect(!r.roles.length || r.roles.some(role=>actor.roles.includes(role)),403,'无权读取');
      }
      const upload=['/api/media','/api/knowledge/imports'].includes(r.pattern);
      const limit=upload?34*1024*1024:r.access==='public'?128*1024:2*1024*1024;
      const body=req.method==='GET'?{}:await readBody(req,limit);
      const result=await r.run({req,res,p:params,url,actor,body});
      if(!res.writableEnded) res.end(JSON.stringify(result??{}));
    } catch(e:any) {
      const code=e.code==='23505'?409:e.status;
      const status=Number.isInteger(code) && code>=400 && code<=599?code:500;
      if(status>=500) console.error(JSON.stringify({requestId,status,type:e.name??'Error'}));
      if(!res.headersSent) {
        res.statusCode=status;
        res.end(JSON.stringify({error:status===500?'服务器处理失败':e.code==='23505'?'记录已存在':e.message,details:e.details,requestId}));
      } else res.end();
    }
  });
}

