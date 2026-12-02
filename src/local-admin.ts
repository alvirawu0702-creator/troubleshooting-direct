import {handleAdminDraftPreview} from './admin-draft-preview.ts';
import {handleAdminPublication} from './admin-publication.ts';
import {inheritedTitleJoin} from './flow-title.ts';
import {createHash} from 'node:crypto';
import {createServer, type IncomingMessage, type ServerResponse} from 'node:http';
import {mkdir, readFile, readdir, realpath} from 'node:fs/promises';
import {createServer as createLock} from 'node:net';
import {isAbsolute,resolve} from 'node:path';
import {migrate, openDb, type Db} from './db.ts';
import {expect, HttpError} from './errors.ts';
import {one,reviewArticleGraph} from './flows.ts';
import {canShareReviewOrigin,pollAdminReviewJobs} from './admin-review-jobs.ts';
import {handleFeishuReviewCallback} from './feishu-review-callback.ts';
import {previewWorkflow} from './workflow-preview.ts';
import {readApprovalSettings,saveApprovalSettings} from './admin-approval-settings.ts';
import {handleAdminReviews} from './admin-reviews.ts';
import {getAdminWorkflow,saveAdminWorkflow} from './admin-workflow.ts';
import {videoFrameSources} from './media.ts';
import {hasRebuildSource,presentDraftInstructions,rebuildArticleVersion} from './admin-rebuild.ts';
import {createImport, getImport, prepareImportForGeneration, runIntakeJob} from './intake.ts';
import {initializeAdminGenerations} from './admin-generations.ts';
import {handleAdminKnowledge,initializeKnowledge} from './admin-knowledge.ts';
import {articleVersions, editArticleDraft, initializeLibrary, listArticles, openPublishedEdit, readArticleDraft, type Editor} from './admin-library.ts';
import {readSystemServiceLinks,saveSystemServiceLinks} from './admin-service-links.ts';
import {setArticleVisibility} from './admin-visibility.ts';
import {createAdminIdentity} from './admin-identity.ts';
import {openAdminSettings} from './admin-settings.ts';
import {requireRole} from './auth.ts';
import {api} from './api.ts';
import {setEngineerGrant,setEngineerStore} from './engineer-reader.ts';
import {pathCatalog,pathReport} from './path-report.ts';
import {seriesCatalog} from './field-guide-series.ts';
import {initializeHostedPublisher,pollFieldGuide,publishStatus} from './field-guide-publisher.ts';
import {listSourceMedia,draftMedia,approveSourceMedia} from './admin-source-media.ts';
import {jobHandler,poll} from './tasks.ts';

const hosted=process.env.NODE_ENV==='production';
const port=Number((hosted?process.env.PORT:process.env.ADMIN_PORT) || 3002);
expect(Number.isInteger(port) && port>0 && port<=65535,422,'后台端口无效');
const host='127.0.0.1:'+port;
const localOrigin='http://'+host;
const origin=hosted?(process.env.APP_ORIGIN || (process.env.RAILWAY_PUBLIC_DOMAIN?'https://'+process.env.RAILWAY_PUBLIC_DOMAIN:'')):localOrigin;
const volume=process.env.RAILWAY_VOLUME_MOUNT_PATH || process.env.LOCAL_ADMIN_DATA_DIR;
if(hosted) {
  expect(origin.startsWith('https://') && new URL(origin).origin===origin,500,'请设置 APP_ORIGIN 或生成 Railway 公网域名');
  expect(isAbsolute(volume || '') && (!process.env.RAILWAY_ENVIRONMENT_ID || process.env.RAILWAY_VOLUME_MOUNT_PATH),500,'生产后台需要挂载持久卷');
  expect(process.env.DATABASE_URL,500,'生产后台需要配置 DATABASE_URL');
}
const directory=resolve((hosted?volume:process.env.LOCAL_ADMIN_DATA_DIR) || '.data/local-admin');
process.env.OBJECT_DIR=resolve(directory,'objects');
if(!hosted)delete process.env.S3_BUCKET;
let settings:ReturnType<typeof openAdminSettings>;
let publicPairing:ReturnType<typeof initializeHostedPublisher>;
let identity:Awaited<ReturnType<typeof createAdminIdentity>>;
let generations:Awaited<ReturnType<typeof initializeAdminGenerations>>;
const reviewStop=new AbortController();
let reviewWorker:Promise<void>|undefined;

function modelStatus() {
  const status=settings.glmStatus();
  return {...status,configId:status.settingsVersion};
}
async function jsonBody(req:IncomingMessage,limit:number) {
  expect(req.headers['content-type']?.split(';')[0]?.trim().toLowerCase()==='application/json',415,'需要 JSON 请求体');
  expect(Number(req.headers['content-length'] || 0)<=limit,413,'请求体超过限制');
  const parts:Buffer[]=[];
  let length=0;
  for await(const chunk of req) {
    length+=chunk.length;
    expect(length<=limit,413,'请求体超过限制');
    parts.push(Buffer.from(chunk));
  }
  let body;
  try { body=JSON.parse(Buffer.concat(parts).toString('utf8')); }
  catch { throw new HttpError(400,'请求体不是有效 JSON'); }
  expect(body && typeof body==='object' && !Array.isArray(body),422,'请求体须为对象');
  return body;
}
function send(res:ServerResponse,data:unknown,status=200) {
  res.writeHead(status,{'Content-Type':'application/json; charset=utf-8'}).end(JSON.stringify(data));
}
async function publicSource(db:Db,id:string) {
  const {id:sourceId,title,blocks,warnings,state,kind}=await getImport(db,id);
  return {id:sourceId,title,blocks,warnings,state,kind};
}
async function completeImport(db:Db,jobId:string,editor:Editor) {
  try {
    return await db.tx(async tx=>{
      const job=await one(tx,'SELECT * FROM job WHERE id=$1 FOR UPDATE',[jobId]);
      if(job.state==='done') return job.result;
      expect(job.kind==='import',422,'无法识别的导入任务');
      await requireRole(tx,editor.tenant,editor.id,['editor','admin']);
      const result=await runIntakeJob(tx,'import',job.payload,undefined,false);
      await tx.query("UPDATE job SET state='done',attempts=attempts+1,last_error=NULL,result=$2 WHERE id=$1",[jobId,JSON.stringify(result)]);
      return result;
    });
  } catch(error:any) {
    await db.query("UPDATE job SET state='failed',attempts=attempts+1,last_error=$2 WHERE id=$1 AND state<>'done'",[jobId,String(error.status || 'worker_error')]);
    throw error;
  }
}
const workspaceLock=createLock(socket=>socket.destroy());
async function workspaceDb() {
  await mkdir(directory,{recursive:true,mode:0o700});
  const canonical=await realpath(directory);
  const lockName='flow-authoring-'+createHash('sha256').update(process.platform==='win32'?canonical.toLowerCase():canonical).digest('hex').slice(0,32);
  const lockPath=process.platform==='win32'?'\\\\.\\pipe\\'+lockName:
    process.platform==='linux'?'\0'+lockName:resolve(directory,'workspace.sock');
  await new Promise<void>((done,fail)=>{
    workspaceLock.once('error',fail);
    workspaceLock.listen(lockPath,()=>{workspaceLock.removeListener('error',fail);done();});
  });
  if(hosted)return openDb(process.env.DATABASE_URL,undefined,{exclusiveAdmin:true});
  // Reuse an existing installation in place, including the previous per-port layout.
  const dirs=(await readdir(directory,{withFileTypes:true})).filter(entry=>entry.isDirectory()).map(entry=>entry.name);
  const existing=dirs.filter(name=>name==='database' || /^pg-\d+$/.test(name));
  let database=process.env.LOCAL_ADMIN_DB_NAME;
  if (database) expect(existing.includes(database),422,'LOCAL_ADMIN_DB_NAME 必须指定数据目录中已有的资料库');
  else if (existing.length>1) {
    database='pg-'+port;
    expect(existing.includes(database),409,'检测到多个旧资料库，请用 LOCAL_ADMIN_DB_NAME 指定要打开的库');
  } else database=existing[0] || 'database';
  return openDb('',resolve(directory,database));
}
async function initialize() {
  const db=await workspaceDb();
  await migrate(db);
  settings=openAdminSettings(directory);
  if(hosted)publicPairing=initializeHostedPublisher(settings,process.env.FIELD_GUIDE_SITE_ORIGIN);
  identity=await createAdminIdentity(db,{localOrigin,publicOrigin:hosted?origin:undefined,directory});
  await initializeLibrary(db);
  await initializeKnowledge(db);
  generations=await initializeAdminGenerations(db,settings);
  const workers=[pollAdminReviewJobs(db,reviewStop.signal,identity.notificationConfig),pollFieldGuide(db,settings,reviewStop.signal)];
  if(hosted)workers.push(poll(db,reviewStop.signal,jobHandler(db),['import','model','purge']));
  reviewWorker=Promise.all(workers).then(()=>{});
  return db;
}
const files:Record<string,[string,string]>={
  '/admin/titan-brand.svg':['titan-brand.svg','image/svg+xml'],
  '/admin/titan.css':['titan.css','text/css'],
  '/admin/titan-editor.css':['titan-editor.css','text/css'],
  '/admin/titan-publish.css':['titan-publish.css','text/css'],
  '/admin/titan-preview.js':['titan-preview.js','text/javascript'],
  '/admin/release-history.js':['release-history.js','text/javascript'],
  '/admin/':['index.html','text/html'], '/admin/app.js':['app.js','text/javascript'],
  '/admin/review.js':['review.js','text/javascript'], '/admin/approval.js':['approval.js','text/javascript'],
  '/admin/accounts.js':['accounts.js','text/javascript'],
  '/admin/knowledge.js':['knowledge.js','text/javascript'], '/admin/knowledge.css':['knowledge.css','text/css'],
  '/admin/knowledge-editor.js':['knowledge-editor.js','text/javascript'],
  '/admin/editor.js':['editor.js','text/javascript'], '/admin/style.css':['style.css','text/css'],
  '/admin/editor.css':['editor.css','text/css'], '/admin/flow-canvas.js':['flow-canvas.js','text/javascript'],
  '/admin/step-media.js':['step-media.js','text/javascript'],
  '/admin/step-body.js':['step-body.js','text/javascript'], '/admin/body-layout.js':['body-layout.js','text/javascript'],
  '/admin/service-links.js':['service-links.js','text/javascript'],
  '/admin/flow-canvas.css':['flow-canvas.css','text/css'],
  '/admin/workflow-canvas.js':['workflow-canvas.js','text/javascript'], '/admin/workflow-canvas.css':['workflow-canvas.css','text/css'],
  '/admin/path-analysis.js':['path-analysis.js','text/javascript'],
  '/admin/path-overview.js':['path-overview.js','text/javascript'],
  '/admin/path-analysis.css':['path-analysis.css','text/css'],
  '/admin/segway-ninebot-logo.jpg':['segway-ninebot-logo.jpg','image/jpeg'],
  '/admin/workflow-preview.js':['workflow-preview.js','text/javascript'],
};
let ready:Promise<Db>;
let publicRouter:ReturnType<typeof api>|undefined;
let apiCredentials:{appId:string;appSecret:string;tenantKey:string}|undefined;
async function serve(req:IncomingMessage,res:ServerResponse) {
  res.setHeader('Cache-Control','no-store');
  res.setHeader('X-Content-Type-Options','nosniff');
  res.setHeader('Referrer-Policy','no-referrer');
  res.setHeader('Cross-Origin-Resource-Policy','same-origin');
  res.setHeader('Content-Security-Policy',`default-src 'self'; img-src 'self' https:; media-src 'self' https:; frame-src ${videoFrameSources}; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'`);
  const db=await ready;
  if(req.method==='GET' && req.url==='/healthz') {
    await db.query('SELECT 1');
    return send(res,{status:'ok'});
  }
  identity.checkHost(req);
  const url=new URL(req.url || '/',origin);
  const path=url.pathname;
  if(req.method==='GET' && path==='/.well-known/field-guide-publisher.json') {
    if(!publicPairing)throw new HttpError(404,'未配置网站发布配对');
    return send(res,publicPairing);
  }
  if(path==='/admin/feishu/card-callback') return handleFeishuReviewCallback(db,identity.notificationConfig(),req,res);
  const engineerRoute=path.startsWith('/api/engineer/') || path.startsWith('/api/internal/');
  if(engineerRoute || path==='/api/events' || path.startsWith('/api/public/') || (hosted && (path.startsWith('/api/') || path==='/health'))) {
    const cfg=hosted || engineerRoute?identity.notificationConfig():undefined;
    if(!publicRouter || apiCredentials?.appId!==cfg?.appId || apiCredentials?.appSecret!==cfg?.appSecret || apiCredentials?.tenantKey!==cfg?.tenantKey) {
      publicRouter=api(db,{appId:cfg?.appId||'',appSecret:cfg?.appSecret||'',tenantKey:cfg?.tenantKey||'',origin,redirectUri:origin+'/api/auth/callback'});
      apiCredentials=cfg;
    }
    publicRouter.emit('request',req,res);
    return;
  }
  if(await identity.handle(req,res,url)) return;
  if(path==='/admin/api/auth/password') {
    expect(req.method==='POST',405,'请使用 POST 登录');
    return send(res,await identity.loginPassword(req,res,await jsonBody(req,2048)));
  }
  if(req.method==='GET' && (path==='/' || path==='/admin')) return res.writeHead(302,{Location:'/admin/'}).end();
  if(req.method==='GET' && path==='/favicon.ico') return res.writeHead(204).end();
  if(req.method==='GET' && Object.hasOwn(files,path)){
    const [file,mime]=files[path];
    const bytes=await readFile(new URL('../admin/'+file,import.meta.url));
    return res.writeHead(200,{'Content-Type':mime+'; charset=utf-8'}).end(bytes);
  }
  expect(path.startsWith('/admin/api/'),404,'未找到本机后台接口');
  if(await handleAdminDraftPreview(db,identity,req,res,path,jsonBody)) return;
  if(await handleAdminPublication(db,identity,req,res,path,jsonBody)) return;
  if(await handleAdminReviews(db,identity,req,res,path,jsonBody,presentDraftInstructions)) return;
  if(await handleAdminKnowledge(db,settings,identity,req,res,url,jsonBody)) return;
  if(req.method==='GET' && path==='/admin/api/session'){
    const session=await identity.session(req,res);
    return send(res,{...session,seriesCatalog,knowledgeModule:true,businessRules:true,stepButtons:true,stepBodies:true,serviceDestinations:true,ai:session.canEdit?modelStatus():null});
  }
  const isSettings=path.startsWith('/admin/api/settings/') || path==='/admin/api/members';
  const visibility=/^\/admin\/api\/flows\/([a-f0-9-]{36})\/visibility$/.exec(path);
  const roles=isSettings ? ['admin'] : ['editor','admin'];
  const oldServiceRoute=/^\/admin\/api\/flows\/[a-f0-9-]{36}\/service$/.test(path);
  const draft=/^\/admin\/api\/drafts\/([a-f0-9-]{36})$/.exec(path);
  const catalog=/^\/admin\/api\/drafts\/([a-f0-9-]{36})\/source-media$/.exec(path);
  const asset=/^\/admin\/api\/drafts\/([a-f0-9-]{36})\/media\/([a-f0-9-]{36})$/.exec(path);
  const source=/^\/admin\/api\/imports\/([a-f0-9-]{36})$/.exec(path);
  const prepare=/^\/admin\/api\/imports\/([a-f0-9-]{36})\/prepare$/.exec(path);
  const versions=/^\/admin\/api\/flows\/([a-f0-9-]{36})\/versions$/.exec(path);
  if(req.method==='GET'){
    const reader=await identity.authorize(req,roles,false);
    if(path==='/admin/api/path-analysis/catalog') return send(res,await pathCatalog(db,reader.tenant));
    if(path==='/admin/api/path-analysis/report') return send(res,await pathReport(db,reader.tenant,url.searchParams));
    if(path==='/admin/api/series') return send(res,seriesCatalog);
    if(path==='/admin/api/field-guide/status') return send(res,publishStatus);
    if(catalog) return send(res,await listSourceMedia(db,catalog[1],reader));
    if(asset) {
      const media=await draftMedia(db,asset[1],asset[2],reader);
      return res.writeHead(200,{'Content-Type':media.mime,'Content-Length':media.bytes.length}).end(media.bytes);
    }
    const generation=/^\/admin\/api\/generations\/([^/]+)$/.exec(path);
    if(generation) return send(res,await generations.status(decodeURIComponent(generation[1]),reader));
    if(path==='/admin/api/settings/glm') return send(res,modelStatus());
    if(path==='/admin/api/settings/accounts') return send(res,await identity.listAccounts());
    if(path==='/admin/api/settings/service-links') return send(res,await readSystemServiceLinks(db));
    if(path==='/admin/api/workflow') return send(res,await getAdminWorkflow(db,modelStatus().model));
    if(path==='/admin/api/settings/feishu') return send(res,await identity.settings());
    if(path==='/admin/api/settings/approval') {
      const config=identity.settings();
      return send(res,{...await readApprovalSettings(db,reader.tenant),connection:{
        linked:config.mode==='feishu',sharedPreview:canShareReviewOrigin(config.origin),
        cardCredentials:config.hasEncryptKey || config.hasVerificationToken,siteState:publishStatus.state
      }});
    }
    if(path==='/admin/api/settings/approval/people') return send(res,await identity.searchApprovalPeople(req,reader,url.searchParams));
    if(path==='/admin/api/members') return send(res,await identity.members());
    if(path==='/admin/api/flows') return send(res,await listArticles(db,url.searchParams));
    if(path==='/admin/api/imports'){
      const q=(url.searchParams.get('q') || '').trim();
      expect(q.length<=200,422,'文档搜索词过长');
      const sources=await db.query(`SELECT id,title,filename,kind FROM (
        SELECT DISTINCT ON (source_hash,kind,title) id,title,filename,kind,created_at FROM knowledge_imports
        WHERE state='ready' AND reparsed_from IS NULL AND parser_version IS DISTINCT FROM 'kb-1'
          AND NOT EXISTS (SELECT FROM kb_staged_import s WHERE s.import_id=knowledge_imports.id)
          AND (strpos(lower(title),lower($1))>0 OR strpos(lower(filename),lower($1))>0)
        ORDER BY source_hash,kind,title,created_at DESC,id
      ) s ORDER BY created_at DESC,id LIMIT 50`,[q]);
      return send(res,sources.rows);
    }
    if(versions) return send(res,await articleVersions(db,versions[1]));
    if(path==='/admin/api/drafts') return send(res,(await db.query(`SELECT d.id,COALESCE(n.title,d.graph->>'title') AS title,d.revision,d.source_id,d.state,g.method,g.created_at
      FROM draft d JOIN local_admin_generations g ON d.id=g.draft_id
      ${inheritedTitleJoin('d')} ORDER BY g.created_at DESC`)).rows);
    if(oldServiceRoute) throw new HttpError(410,'默认地址已移至系统设置的外部系统跳转配置，请刷新后台');
    if(draft) {
      const saved=await readArticleDraft(db,draft[1],reader.tenant);
      const [graph,canRebuild]=await Promise.all([presentDraftInstructions(db,saved,reader.tenant),hasRebuildSource(db,draft[1],reader.tenant)]);
      return send(res,{...saved,graph:await reviewArticleGraph(db,graph,saved.source_id),canRebuild});
    }
    if(source) return send(res,await publicSource(db,source[1]));
  }
  expect(req.method==='POST' || req.method==='PATCH',404,'未找到本机后台接口');
  const workflowWrite=path==='/admin/api/workflow';
  const editor=await identity.authorize(req,oldServiceRoute || visibility || workflowWrite?['admin']:roles,true);
  if(oldServiceRoute) throw new HttpError(410,'默认地址已移至系统设置的外部系统跳转配置，请刷新后台');
  const body=await jsonBody(req,workflowWrite || path==='/admin/api/workflow/preview'?320*1024:isSettings || visibility?8192:16*1024*1024);
  if(req.method==='POST' && workflowWrite) return send(res,await saveAdminWorkflow(db,modelStatus().model,editor,body));
  if(req.method==='POST' && ['/admin/api/settings/engineer-grant','/admin/api/settings/engineer-store'].includes(path)) {
    expect(identity.notificationConfig()?.tenantKey===editor.tenant,409,'请先绑定工程师所属飞书租户');
    if(path.endsWith('/engineer-store'))return send(res,await setEngineerStore(db,editor.tenant,editor.id,body.storeId,body.enabled));
    return send(res,await setEngineerGrant(db,editor.tenant,editor.id,body.openId,body.enabled,body.storeId));
  }
  if(req.method==='POST' && path==='/admin/api/settings/accounts') return send(res,await identity.saveAccount(editor,undefined,body));
  const account=/^\/admin\/api\/settings\/accounts\/(pwd_[a-f0-9-]{36})$/.exec(path);
  if(req.method==='PATCH' && account) return send(res,await identity.saveAccount(editor,account[1],body));
  if(req.method==='PATCH' && visibility) return send(res,await setArticleVisibility(db,visibility[1],editor,body));
  if(req.method==='PATCH' && path==='/admin/api/settings/service-links') return send(res,await saveSystemServiceLinks(db,editor,body));
  if(req.method==='PATCH' && draft) return send(res,await editArticleDraft(db,draft[1],body,editor));
  if(req.method==='POST'){
    if(path==='/admin/api/workflow/preview') return send(res,await previewWorkflow(db,body));
    if(path==='/admin/api/settings/approval') {
      expect(identity.settings().mode==='feishu',409,'请先连接企业飞书，再配置审批流程');
      return send(res,await saveApprovalSettings(db,editor,body));
    }
    if(catalog) return send(res,await approveSourceMedia(db,catalog[1],body,editor));
    const publishedEdit=/^\/admin\/api\/drafts\/([a-f0-9-]{36})\/edit-published$/.exec(path);
    if(publishedEdit) return send(res,await openPublishedEdit(db,publishedEdit[1],editor));
    const rebuild=/^\/admin\/api\/drafts\/([a-f0-9-]{36})\/rebuild$/.exec(path);
    if(rebuild) return send(res,await rebuildArticleVersion(db,rebuild[1],body.requestKey,editor));
    if(prepare){
      const source=await db.tx(async tx=>{
        await requireRole(tx,editor.tenant,editor.id,['editor','admin']);
        const result=await prepareImportForGeneration(tx,prepare[1],editor.id);
        if(result.jobId)await tx.query(`UPDATE job SET payload=payload||'{"runner":"workbench"}'::jsonb WHERE id=$1`,[result.jobId]);
        return result;
      });
      if(source.jobId) await completeImport(db,source.jobId,editor);
      return send(res,await publicSource(db,source.id));
    }
    if(path==='/admin/api/settings/feishu') return send(res,await identity.configure(body,editor,req,res));
    if(path==='/admin/api/members') return send(res,await identity.setMember(editor,body));
    if(path==='/admin/api/settings/glm'){
      const status=await db.tx(async tx=>{
        await requireRole(tx,editor.tenant,editor.id,['admin']);
        expect(!generations.busy(),409,'请在当前模型生成结束后更改配置');
        settings.saveGlm(body);
        return modelStatus();
      });
      return send(res,status);
    }
    if(path==='/admin/api/imports'){
      const imported=await db.tx(async tx=>{
        await requireRole(tx,editor.tenant,editor.id,['editor','admin']);
        const result=await createImport(tx,editor.id,body);
        await tx.query(`UPDATE job SET payload=payload||'{"runner":"workbench"}'::jsonb WHERE id=$1`,[result.jobId]);
        return result;
      });
      await completeImport(db,imported.jobId,editor);
      return send(res,await publicSource(db,imported.id));
    }
    if(path==='/admin/api/generations') return send(res,await generations.submit(body,editor,true),202);
    if(path==='/admin/api/generate') return send(res,await generations.submit(body,editor,false));
  }
  throw new HttpError(404,'未找到本机后台接口');
}
const server=createServer({requestTimeout:120000,headersTimeout:10000},(req,res)=>{
  void serve(req,res).catch((error:any)=>{
    const status=Number.isInteger(error.status) && error.status>=400 && error.status<600 ? error.status : 500;
    if(!res.headersSent) res.writeHead(status,{'Content-Type':'application/json; charset=utf-8'});
    res.end(JSON.stringify({error:status===500?'本地后台处理失败':error.message,
      details:error instanceof HttpError && (status===422 || status===409) ? error.details : undefined}));
  });
});
server.listen(port,hosted?'0.0.0.0':'127.0.0.1',()=>{
  ready=initialize();
  ready.then(()=>console.log('排障流配置后台 '+origin+'/admin/')).catch((error)=>{
    console.error(error instanceof HttpError ? error.message : error.code==='EADDRINUSE'?'此资料库已在另一个后台打开':'后台初始化失败，请检查数据目录权限及配置。');
    workspaceLock.close();
    server.close(()=>process.exit(1));
  });
});
async function stop() {
  reviewStop.abort();
  server.close(async()=>{ if(ready) {const db=await ready;await reviewWorker;await generations.drain();await db.close();} workspaceLock.close(); });
}
process.once('SIGINT',stop);
process.once('SIGTERM',stop);
