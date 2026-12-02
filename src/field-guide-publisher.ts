import {inheritedTitleJoin} from './flow-title.ts';
import {createHash,createPublicKey,generateKeyPairSync,sign} from 'node:crypto';
import {setTimeout as pause} from 'node:timers/promises';
import type {Db} from './db.ts';
import type {AdminSettings} from './admin-settings.ts';
import {readMedia} from './media.ts';
import {normalizeSeriesCodes,releaseLanguage} from './field-guide-series.ts';
import {catalogChanges,releaseEvents} from './flows.ts';
import {visibleMediaFields,type FlowGraph,type Step} from './graph.ts';
import {getBodyLayout} from '../admin/body-layout.js';
import {articleLocale,articleServiceText} from '../admin/service-links.js';

export type Publisher={origin:string;privateKey:string};
export function initializeHostedPublisher(settings:AdminSettings,siteOrigin:string|undefined) {
  if(!siteOrigin)return;
  const url=URL.parse(siteOrigin);
  if(url?.protocol!=='https:' || ![url.origin,url.origin+'/'].includes(siteOrigin))
    throw Error('FIELD_GUIDE_SITE_ORIGIN 必须是完整的 HTTPS 站点源');
  // Initialization holds the shared workbench database lock. Keep the same identity across releases.
  const previous=settings.readSecret<Publisher>('field-guide-publisher');
  if(previous && previous.origin!==url.origin)return;
  const publisher=previous ?? {origin:url.origin,privateKey:generateKeyPairSync('ed25519',{
    privateKeyEncoding:{format:'pem',type:'pkcs8'},publicKeyEncoding:{format:'pem',type:'spki'}
  }).privateKey};
  const key=createPublicKey(publisher.privateKey);
  if(key.asymmetricKeyType!=='ed25519')throw Error('网站发布身份应为 Ed25519');
  if(!previous)settings.writeSecret('field-guide-publisher',publisher);
  return {origin:url.origin,publicKey:key.export({format:'pem',type:'spki'}).toString()};
}
const digest=(b:Buffer)=>createHash('sha256').update(b).digest('hex');
async function exchange(config:Publisher,method:string,path:string,bytes:Buffer=Buffer.alloc(0)) {
  const stamp=String(Date.now()),hash=digest(bytes);
  const signature=sign(null,Buffer.from([method,path,stamp,hash].join('\n')),config.privateKey).toString('base64');
  const response=await fetch(config.origin+path,{method,redirect:'error',signal:AbortSignal.timeout(90000),
    headers:{'x-melody-time':stamp,'x-melody-digest':hash,'x-melody-signature':signature},
    ...(method==='PUT'&&{body:new Uint8Array(bytes)})});
  if(method==='HEAD' && response.status===404)return false;
  if(!response.ok)throw Error('Hostinger 同步 HTTP '+response.status);
  return method==='GET'?await response.json():true;
}

const readerVersion=2;
function readableOnSite(step:Step,sharedSteps:boolean) {
  return sharedSteps || (step.actor==='owner' && step.scope!=='restricted');
}
function ownerGraph(graph:FlowGraph,sharedSteps:boolean,assets:ReadonlyMap<string,{hash:string;mime:string}>) {
  const steps=graph.steps.map(s=>{
    const unavailable=s.media?.some(m=>m.required && !assets.has(m.assetId));
    // Earlier site software cannot show risk notices or interpret a redacted required attachment.
    if(!readableOnSite(s,sharedSteps) || (unavailable && !sharedSteps))
      return {id:s.id,actor:'professional',kind:'stop',scope:'restricted',title:'',body:'',actions:[]};
    const {id,actor,kind,scope,title,body,question,safety,phase,customButtons,requires,stopWhen}=s;
    const shown=visibleMediaFields((s.media??[]).filter(m=>assets.has(m.assetId)),s.supplements??[]);
    return {id,actor,kind,scope,title,body,question,safety,phase,customButtons,requires,stopWhen,...shown,
      ...(s.bodyLayout && {bodyLayout:getBodyLayout({...s,...shown})}),...(unavailable && {requiredMediaUnavailable:true}),
      end:s.end&&{approved:s.end.approved,requires:s.end.requires},
      actions:s.actions.map(({id,type,label,target,when,sets,url,sku})=>({id,type,label,target,when,sets,url,sku}))};
  });
  const readerService=articleServiceText(graph);
  return {language:articleLocale(graph),...(readerService && {readerService}),entry:graph.entry,service:graph.service,steps};
}
export async function syncPublicReleases(db:Db,config:Publisher) {
  const remote=await exchange(config,'GET','/_melody/state');
  const seq=async (tx:Db)=>Number((await tx.query('SELECT COALESCE(max(id),0) AS seq FROM audit WHERE action=ANY($1::text[])',[catalogChanges])).rows[0].seq);
  const localSequence=await seq(db);
  if(!Number.isSafeInteger(remote.sequence) || remote.sequence>localSequence)throw Error('站点版本与本机发布记录不匹配');
  const sharedSteps=Number.isSafeInteger(remote.readerVersion) && remote.readerVersion>=readerVersion;
  const currentReader=remote.catalogReaderVersion??0;
  if(![0,readerVersion].includes(currentReader) || (!sharedSteps && currentReader===readerVersion))throw Error('站点阅读器版本不兼容');
  if(remote.sequence===localSequence && (!sharedSteps || currentReader===readerVersion))return localSequence;
  const {sequence,rows,withdrawn}=await db.tx(async tx=>{
    await tx.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ');
    const sequence=await seq(tx);
    const rows=(await tx.query(`SELECT f.id AS flow,f.slug,f.active_release_id AS active,r.id,r.withdrawn_at,r.summary,r.graph,n.title AS knowledge_title
      FROM flow_release r JOIN flow f ON r.flow_id=f.id JOIN review v ON v.id=r.review_id
      ${inheritedTitleJoin('r')}
      WHERE NOT f.disabled AND v.state='published'
        AND (r.direct_link OR jsonb_array_length(COALESCE(r.summary->'seriesCodes','[]'::jsonb))>0)
      ORDER BY f.slug,r.id`)).rows;
    // Deleting a knowledge article removes its frozen snapshots locally. Keep only the
    // published IDs on the site so bookmarked versions stop with its usual 410 response.
    const withdrawn=(await tx.query<{id:string}>(`SELECT release.id FROM audit a
      CROSS JOIN LATERAL jsonb_array_elements_text(a.info->'releaseIds') AS release(id)
      WHERE a.action='delete-flow' ORDER BY a.id,release.id`)).rows;
    return {sequence,rows,withdrawn};
  });
  const releases:any[]=withdrawn.map(({id})=>({id,withdrawn:true}));
  const assets=new Map<string,{hash:string;mime:string}>(),unavailable=new Set<string>();
  for(const row of rows) {
    if(row.withdrawn_at){releases.push({id:row.id,withdrawn:true});continue;}
    const source:FlowGraph={...row.graph,language:releaseLanguage(row.summary,row.graph)};
    for(const step of source.steps.filter(s=>readableOnSite(s,sharedSteps))) for(const ref of step.media||[]) {
      if(assets.has(ref.assetId) || unavailable.has(ref.assetId))continue;
      let media;
      try{media=await readMedia(db,ref.assetId,true);}catch(e:any){
        if(e.status!==404 && e.code!=='ENOENT' && e.name!=='NoSuchKey')throw e;
        unavailable.add(ref.assetId);continue;
      }
      const path='/_melody/assets/'+media.sha256;
      if(!await exchange(config,'HEAD',path))await exchange(config,'PUT',path,media.bytes);
      assets.set(ref.assetId,{hash:media.sha256,mime:media.mime});
    }
    const graph=ownerGraph(source,sharedSteps,assets);
    const {title,description,applicability,service,seriesCodes}=row.summary;
    releases.push({id:row.id,flowId:row.flow,slug:row.slug,active:row.active===row.id,
      summary:{title:row.knowledge_title ?? title,description,applicability,service,language:graph.language,...(graph.readerService && {readerService:graph.readerService}),seriesCodes:normalizeSeriesCodes(seriesCodes)},graph});
  }
  await exchange(config,'PUT','/_melody/catalog',Buffer.from(JSON.stringify({sequence,...(sharedSteps && {readerVersion}),releases,assets:Object.fromEntries(assets)})));
  return sequence;
}
export const publishStatus:{state:string;checkedAt?:string;message?:string;siteOrigin?:string;syncedThrough?:number}={state:'unconfigured'};
export async function pollFieldGuide(db:Db,settings:AdminSettings,signal:AbortSignal){
  let wake=new AbortController();
  let lastTarget:string|undefined;
  const onPublish=(source:Db)=>{if(source===db)wake.abort();};
  releaseEvents.on('published',onPublish);
  try {
    while(!signal.aborted){
      wake=new AbortController();
      try {
        const config=settings.readSecret<Publisher>('field-guide-publisher');
        const url=config && new URL(config.origin);
        const siteOrigin=url?.protocol==='https:' && !url.username && !url.password ? url.origin : undefined;
        if(lastTarget!==config?.origin || !config){
          delete publishStatus.syncedThrough;
          publishStatus.state=config?'syncing':'unconfigured';
        }
        lastTarget=config?.origin;
        publishStatus.siteOrigin=siteOrigin;
        if(config){
          publishStatus.syncedThrough=await syncPublicReleases(db,config);
          publishStatus.state='connected';delete publishStatus.message;
        } else publishStatus.state='unconfigured';
      }catch(e:any){
        publishStatus.state='retrying';
        publishStatus.message=e.message?.startsWith('Hostinger 同步 HTTP ')?e.message:'无法同步，后台将自动重试';
      }
      publishStatus.checkedAt=new Date().toISOString();
      await pause(15000,undefined,{signal:AbortSignal.any([signal,wake.signal])}).catch(()=>{});
    }
  } finally {releaseEvents.off('published',onPublish);}
}
