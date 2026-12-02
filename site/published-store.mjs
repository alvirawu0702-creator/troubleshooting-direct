import {DatabaseSync} from 'node:sqlite';
import {createHash,createPublicKey,verify} from 'node:crypto';
import {existsSync,mkdirSync,readFileSync} from 'node:fs';
import {homedir} from 'node:os';
import {join} from 'node:path';
import {resolveStepWithMedia} from './owner-engine.mjs';
import {articleLocale,articleTag,professionalRiskNotice,serviceCopy} from './owner/service-links.js';

const trusted=createPublicKey(readFileSync(new URL('railway-publisher-public.pem',import.meta.url)));
const series=new Set(JSON.parse(readFileSync(new URL('series.json',import.meta.url),'utf8')).map(s=>s.id));
const storeRoot=process.env.FIELD_GUIDE_STORE_DIR||join(homedir(),'.segway-ninebot-field-guide');
const dir=join(storeRoot,'railway');
mkdirSync(dir,{recursive:true,mode:0o700});
const db=new DatabaseSync(join(dir,'published.sqlite'));
db.exec('PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000; CREATE TABLE IF NOT EXISTS catalog (id INTEGER PRIMARY KEY,sequence INTEGER NOT NULL,digest TEXT NOT NULL,body TEXT NOT NULL); CREATE TABLE IF NOT EXISTS assets(hash TEXT PRIMARY KEY,bytes BLOB NOT NULL);');
const status=db.prepare('SELECT sequence,digest FROM catalog WHERE id=1');
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');

// One public guide predates the hosted workbench. Only its already-live release
// can be read from the previous site archive, using that archive's own assets.
const legacyId='2fcca555-c734-4cd8-a7a1-cd1df6f23789';
const legacySlug='draft-ca11a701-c046-4911-a9ce-e205d96a9a7e';
db.exec('CREATE TABLE IF NOT EXISTS claimed_legacy_release(id TEXT PRIMARY KEY)');
const claimed=db.prepare('SELECT 1 FROM claimed_legacy_release WHERE id=?');
function openLegacyGuide(){
  const path=join(storeRoot,'published.sqlite');
  if(!existsSync(path) || claimed.get(legacyId))return null;
  const archive=new DatabaseSync(path,{readOnly:true});
  try {
    const hasCatalog=archive.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='catalog'").get();
    const row=hasCatalog && archive.prepare('SELECT body FROM catalog WHERE id=1').get();
    if(row){
      const catalog=JSON.parse(row.body);
      const release=catalog.releases.find(r=>r.id===legacyId && r.slug===legacySlug && r.active && !r.withdrawn);
      if(release)return {db:archive,release,catalog:{readerVersion:catalog.readerVersion,assets:catalog.assets}};
    }
  } catch(error) {archive.close();throw error;}
  archive.close();
  return null;
}
const archivedGuide=openLegacyGuide();
function legacyGuide(){
  return archivedGuide && !claimed.get(legacyId) ? archivedGuide : null;
}
function visibility(releases){
  return JSON.stringify(releases.map(r=>[r.id,r.flowId,r.slug,Boolean(r.active),Boolean(r.withdrawn),
    [...(r.summary?.seriesCodes || [])].sort()]).sort(([a],[b])=>a.localeCompare(b)));
}
function reply(res,status,data){res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'}).end(JSON.stringify(data));}
async function read(req,limit){const chunks=[];let size=0;for await(const chunk of req){size+=chunk.length;if(size>limit)throw Object.assign(Error(),{status:413});chunks.push(chunk);}return Buffer.concat(chunks);}
export async function acceptPublication(req,res,path){
  const stamp=req.headers['x-melody-time'],digest=req.headers['x-melody-digest'],sig=req.headers['x-melody-signature'];
  if(typeof stamp!=='string'||!/^\d{13}$/.test(stamp)||Math.abs(Date.now()-Number(stamp))>300000||!/^([a-f0-9]{64})$/.test(digest||'')||typeof sig!=='string'||
    !verify(null,Buffer.from([req.method,path,stamp,digest].join('\n')),trusted,Buffer.from(sig,'base64')))return reply(res,403,{error:'发布身份无效'});
  if(req.method==='GET' && path==='/_melody/state'){
    const catalog=latest();
    return reply(res,200,{sequence:catalog.sequence,readerVersion:2,catalogReaderVersion:catalog.readerVersion??0});
  }
  const hash=path.match(/^\/_melody\/assets\/([a-f0-9]{64})$/)?.[1];
  if(req.method==='HEAD' && hash){res.writeHead(db.prepare('SELECT 1 FROM assets WHERE hash=?').get(hash)?200:404).end();return;}
  if(req.method!=='PUT'||(!hash&&path!=='/_melody/catalog'))return reply(res,404,{error:'未知发布操作'});
  const bytes=await read(req,hash?24*1024*1024:64*1024*1024);
  if(sha(bytes)!==digest||(hash&&hash!==digest))return reply(res,422,{error:'发布内容校验失败'});
  if(hash){db.prepare('INSERT OR IGNORE INTO assets VALUES(?,?)').run(hash,bytes);return reply(res,200,{ok:true});}
  const body=bytes.toString('utf8'),data=JSON.parse(body);
  if(!Number.isSafeInteger(data.sequence)||data.sequence<0||!Array.isArray(data.releases)||!data.assets)return reply(res,422,{error:'无效的快照'});
  const version=data.readerVersion??0;
  if(version!==0 && version!==2)return reply(res,422,{error:'不支持的快照格式'});
  const has=db.prepare('SELECT 1 FROM assets WHERE hash=?');
  if(Object.values(data.assets).some(a=>!a||!has.get(a.hash)))return reply(res,409,{error:'素材尚未传齐'});
  db.exec('BEGIN IMMEDIATE');
  try{
    const current=status.get();
    const previous=latest(),previousVersion=previous.readerVersion??0;
    const upgrade=current?.sequence===data.sequence && version===2 && previousVersion===0 &&
      visibility(data.releases)===visibility(previous.releases);
    if(current && (current.sequence>data.sequence || version<previousVersion ||
      (current.sequence===data.sequence && current.digest!==digest && !upgrade))){
      db.exec('ROLLBACK');return reply(res,409,{error:'快照版本已变化'});
    }
    db.prepare('INSERT OR REPLACE INTO catalog VALUES(1,?,?,?)').run(data.sequence,digest,body);
    if(data.releases.some(r=>r.id===legacyId || r.slug===legacySlug))
      db.prepare('INSERT OR IGNORE INTO claimed_legacy_release VALUES(?)').run(legacyId);
    db.exec('COMMIT');
  }catch(e){db.exec('ROLLBACK');throw e;}
  reply(res,200,{ok:true});
}
let cached={sequence:-1,releases:[],assets:{}};
let cachedDigest;
function latest(){
  const current=status.get();
  if(current && current.digest!==cachedDigest){
    cached=JSON.parse(db.prepare('SELECT body FROM catalog WHERE id=1').get().body);
    cachedDigest=current.digest;
  }
  return cached;
}
function releaseLanguage(release){
  return articleTag(release.summary?.language) || articleTag(release.graph?.language) ||
    articleLocale({...release.summary,...release.graph});
}

export function publishedCounts(language){
  const counts=new Map();
  const archive=legacyGuide();
  const current=latest().releases;
  const releases=archive ? current.concat(archive.release) : current;
  for(const release of releases){
    if(!release.active || release.withdrawn || releaseLanguage(release)!==language)continue;
    for(const code of new Set(release.summary?.seriesCodes || [])) counts.set(code,(counts.get(code) || 0)+1);
  }
  return counts;
}
export function publishedList(seriesCode,language){
  const archived=legacyGuide();
  const releases=latest().releases;
  return (archived ? releases.concat(archived.release) : releases).filter(r=>r.active && !r.withdrawn && r.summary?.seriesCodes?.includes(seriesCode) && releaseLanguage(r)===language)
    .map(r=>({slug:r.slug,title:r.summary.title,releaseId:r.id,language,
      ...(typeof r.summary.description==='string' && r.summary.description.trim() ? {description:r.summary.description.trim().slice(0,400)} : {})}));
}

export async function publicRead(req,res,path,language){
  let catalog=latest(),assetDb=db;
  const parts=path.split('/'),key=parts[4];
  if(parts[3]==='series'){
    const seriesCode=key.toUpperCase();if(!series.has(seriesCode))return reply(res,404,{error:language==='en'?'Series not found':'未知系列'});
    return reply(res,200,{seriesCode,language,flows:publishedList(seriesCode,language)});
  }
  const bySlug=parts[3]==='flows';
  let r=bySlug?catalog.releases.find(r=>r.active&&r.slug===key):catalog.releases.find(r=>r.id===key);
  if(!r && key===(bySlug?legacySlug:legacyId)){
    const archived=legacyGuide();
    if(archived){r=archived.release;catalog=archived.catalog;assetDb=archived.db;}
  }
  if(!r)return reply(res,404,{error:language==='en'?'No published guide is available':'没有可用的发布版本'});
  if(r.withdrawn)return reply(res,410,{error:language==='en'?'This version has been withdrawn':'此版本已撤回'});
  if(releaseLanguage(r)!==language)return reply(res,404,{code:'language_mismatch',error:language==='en'?'This guide is unavailable in English.':'此流程暂无中文版。'});
  const ids={flowId:r.flowId,releaseId:r.id,language};
  if(parts[3]==='flows')return reply(res,200,ids);
  if(parts.length===5)return reply(res,200,{...r.summary,...ids});
  if(req.headers['content-type']?.split(';')[0]!=='application/json')return reply(res,415,{error:language==='en'?'A JSON request is required':'需要 JSON 请求'});
  let body;try{body=JSON.parse((await read(req,128*1024)).toString('utf8'));}catch(e){return reply(res,e.status||400,{error:language==='en'?'Invalid answer history':'答案路径无效'});}
  let view;try{
    view=await resolveStepWithMedia(r.graph,body.answers,async refs=>{
      const available=new Set();
      for(const ref of refs){
        const hash=catalog.assets[ref.assetId]?.hash;
        const blob=hash && assetDb.prepare('SELECT bytes FROM assets WHERE hash=?').get(hash);
        if(blob && sha(blob.bytes)===hash)available.add(ref.assetId);
      }
      return available;
    });
  }catch{return reply(res,422,{error:language==='en'?'Return to the guide and try again':'请返回入口重新选择'});}
  // Earlier catalogs contain empty professional stop placeholders until the publisher restores them.
  if(!catalog.readerVersion && view.kind==='stop' && !view.title && !view.body){
    view.title=serviceCopy(r.summary).stop;
    delete view.professionalRisk;
  }
  // Tabs opened before the reader upgrade render only body text and its optional layout.
  if(parts[5]==='steps' && view.professionalRisk && body.readerVersion!==2){
    const notice=professionalRiskNotice(r.summary);
    const text=notice.title+' — '+notice.body;
    if(view.bodyLayout)view.bodyLayout=[{type:'paragraph',text},...view.bodyLayout];
    view.body=[text,view.body].filter(Boolean).join('\n\n');
  }
  if(parts[5]==='steps')return reply(res,200,{releaseId:r.id,...view});
  const asset=catalog.assets[parts[6]];
  if(!asset||!view.media.some(ref=>ref.assetId===parts[6]))return reply(res,404,{error:language==='en'?'This media is unavailable in this step':'当前步骤无此素材'});
  const row=assetDb.prepare('SELECT bytes FROM assets WHERE hash=?').get(asset.hash);
  if(!row||sha(row.bytes)!==asset.hash)return reply(res,503,{error:language==='en'?'Media temporarily unavailable':'素材暂不可用'});
  res.writeHead(200,{'Content-Type':asset.mime,'Cache-Control':'no-store'}).end(Buffer.from(row.bytes));
}
