import {createHash, randomUUID} from 'node:crypto';
import type {IncomingMessage,ServerResponse} from 'node:http';
import type {Db} from './db.ts';
import type {AdminSettings} from './admin-settings.ts';
import type {Editor} from './admin-library.ts';
import {expect,HttpError,nonempty} from './errors.ts';
import {createImport,readOriginal,runIntakeJob} from './intake.ts';
import {audit,one,releaseEvents} from './flows.ts';
import {requireRole} from './auth.ts';
import {readMedia,storeObject} from './media.ts';
import {blocksToKnowledgeHtml,knowledgeBody} from './knowledge-body.ts';
import {deleteKnowledge,knowledgeDeleteImpact} from './knowledge-deletion.ts';
import type {Block} from './intake-parse.ts';
import {articleLocale} from '../admin/service-links.js';

type ImportRow={id:string,title:string,filename:string,kind:string,blocks:Block[],warnings:string[],state:string,created_by:string,created_at:Date,reparsed_from?:string};
const roles=['editor','admin'];
const fingerprint=(...values:unknown[])=>createHash('sha256').update(JSON.stringify(values)).digest('hex');
const locale=(title:string,blocks:Block[])=>articleLocale({title,description:blocks.map(b=>b.text).join(' ').slice(0,4000)});
const sourceType=(kind:string)=>kind==='docx'?'Word':'HTML';
const fields=`a.id,a.title,COALESCE((SELECT c.name FROM kb_category c WHERE c.code=a.category_code),'') AS category,
  a.category_code AS "categoryCode",a.status,a.revision,a.updated_at AS updated,
  CASE WHEN r.source_kind='docx' THEN 'Word' ELSE 'HTML' END AS source,r.language,r.original_import_id AS "importId",
  ARRAY(SELECT l.flow_id FROM kb_flow_link l WHERE l.knowledge_id=a.id ORDER BY l.flow_id) AS "flowIds"`;
const historyFields=`knowledge_id AS id,revision,title,category,category_code AS "categoryCode",language,
  source_id AS "sourceId",original_import_id AS "importId",created_at AS updated,created_by AS author,
  CASE WHEN source_kind='docx' THEN 'Word' ELSE 'HTML' END AS source`;
export async function readKnowledge(db:Db,id:string){
  return one(db,`SELECT ${fields},r.body_html AS body,r.source_id AS "sourceId" FROM kb_article a JOIN kb_revision r ON (r.knowledge_id,r.revision)=(a.id,a.revision) WHERE a.id=$1 AND a.deleted_at IS NULL`,[id]);
}
async function getSource(db:Db,id:string):Promise<ImportRow>{
  const row=(await db.query<ImportRow>("SELECT * FROM knowledge_imports WHERE id=$1 AND state='ready' FOR SHARE",[id])).rows[0];
  expect(row,404,'未找到已解析的知识来源');return row;
}
async function editableHtml(db:Db,s:ImportRow,legacy=false) {
  if(s.kind==='html'){
    try {
      const original=await readOriginal(db,s.id);
      return knowledgeBody(original.bytes.toString('utf8'),s,undefined).body;
    }catch(error){if(!legacy)throw error}
  }
  return blocksToKnowledgeHtml(s);
}
async function writeRevision(db:Db,p:{id:string,n:number,source:string,original:string,title:string,category:string|null,html:string,kind:string,actor:string,date?:Date,blocks:Block[]}) {
  await db.query(`INSERT INTO kb_revision(knowledge_id,revision,source_id,original_import_id,title,category,body_html,content_hash,language,source_kind,created_by,created_at,category_code)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,COALESCE($12,now()),(SELECT code FROM kb_category WHERE name=$6))`,
    [p.id,p.n,p.source,p.original,p.title,p.category,p.html,fingerprint(p.title,p.category,p.html),locale(p.title,p.blocks),p.kind,p.actor,p.date??null]);
}

/** Only explicit import and reparse IDs prove historical lineage. Never merge by title or byte hash. */
export async function initializeKnowledge(db:Db) {
  await db.tx(async tx=>{
    await tx.query("SELECT pg_advisory_xact_lock(hashtext('kb/import-backfill'))");
    const {rows}=await tx.query<ImportRow>(`SELECT k.* FROM knowledge_imports k
      WHERE k.state='ready' AND NOT EXISTS (SELECT FROM kb_revision r WHERE r.source_id=k.id)
      AND NOT EXISTS (SELECT FROM kb_staged_import s WHERE s.import_id=k.id OR s.import_id=k.reparsed_from)
      ORDER BY (k.reparsed_from IS NOT NULL),k.created_at,k.id`);
    for(const raw of rows){
      const original=raw.reparsed_from||raw.id;
      const lineage=(await tx.query(`SELECT r.knowledge_id AS id,a.revision,a.deleted_at FROM kb_revision r JOIN kb_article a ON a.id=r.knowledge_id WHERE r.original_import_id=$1 ORDER BY (a.deleted_at IS NULL) DESC,r.revision LIMIT 1 FOR UPDATE OF a`,[original])).rows[0];
      if(lineage?.deleted_at)continue;
      const id=lineage?.id||randomUUID();
      const n=lineage?Number((await one(tx,'SELECT MAX(revision)+1 AS n FROM kb_revision WHERE knowledge_id=$1',[id])).n):1;
      if(!lineage)await tx.query('INSERT INTO kb_article(id,revision,title,created_by,created_at,updated_at) VALUES ($1,$2,$3,$4,$5,$5)',[id,n,raw.title,raw.created_by,raw.created_at]);
      const html=await editableHtml(tx,raw,true);
      await writeRevision(tx,{id,n,source:raw.id,original,title:raw.title,category:null,html,kind:raw.kind,actor:raw.created_by,date:raw.created_at,blocks:raw.blocks});
      // A late historical reparse should not replace a manually maintained revision.
      if(lineage)await tx.query(`UPDATE kb_article SET revision=$2,title=$3,updated_at=$4 WHERE id=$1 AND
        NOT EXISTS(SELECT FROM kb_revision r JOIN knowledge_imports s ON s.id=r.source_id
          WHERE r.knowledge_id=$1 AND s.parser_version='kb-1')`,[id,n,raw.title,raw.created_at]);
    }
    await tx.query(`INSERT INTO kb_flow_link(knowledge_id,flow_id)
      SELECT knowledge_id,flow_id FROM kb_historical_flow_sources
      ORDER BY flow_id,first_used_at,knowledge_id ON CONFLICT DO NOTHING`);
  });
}
function positive(value:string|null,fallback:number,max:number) {
  if(value===null)return fallback;const n=Number(value);expect(Number.isSafeInteger(n)&&n>=1&&n<=max,422,'分页参数无效');return n;
}
export async function listKnowledge(db:Db,params:URLSearchParams) {
  const q=(params.get('q')||'').trim(),cat=params.get('category')||'',status=params.get('status')||'all';
  expect(q.length<=200&&cat.length<=80&&['all','enabled','disabled'].includes(status),422,'筛选参数无效');
  const size=positive(params.get('pageSize'),20,100),page=positive(params.get('page'),1,1_000_000);
  return db.tx(async tx=>{
    const categories=(await tx.query(`SELECT c.code,c.name,count(a.id)::int AS count FROM kb_category c LEFT JOIN kb_article a ON a.category_code=c.code AND a.deleted_at IS NULL GROUP BY c.code,c.name,c.sort_order ORDER BY c.sort_order`)).rows;
    expect(!cat||cat==='uncategorized'||categories.some(c=>c.name===cat),422,'知识分类无效');
    const {totalCount,uncategorizedCount}=await one(tx,'SELECT count(*)::int AS "totalCount",count(*) FILTER (WHERE category_code IS NULL)::int AS "uncategorizedCount" FROM kb_article WHERE deleted_at IS NULL',[]);
    const filter=`a.deleted_at IS NULL AND ($1='' OR strpos(lower(a.title),lower($1))>0 OR strpos(lower(a.id),lower($1))>0)
      AND ($2='' OR a.category_code=$2 OR ($2='uncategorized' AND a.category_code IS NULL)) AND ($3='all' OR a.status=$3)`;
    const args=[q,categories.find(c=>c.name===cat)?.code??cat,status],{total}=await one(tx,'SELECT count(*)::int AS total FROM kb_article a WHERE '+filter,args);
    const current=Math.min(page,Math.max(1,Math.ceil(total/size)));
    const {rows}=await tx.query(`SELECT ${fields} FROM kb_article a JOIN kb_revision r ON (r.knowledge_id,r.revision)=(a.id,a.revision)
      WHERE ${filter} ORDER BY a.updated_at DESC,a.id LIMIT $4 OFFSET $5`,[...args,size,(current-1)*size]);
    return {items:rows,total,page:current,pageSize:size,categories,totalCount,uncategorizedCount};
  });
}
export async function stageKnowledgeImport(db:Db,actor:Editor,data:any) {
  const kind=data.kind;
  expect(kind==='html'||kind==='docx',422,'请选择 HTML 或 Word 来源');
  const filename=String(data.filename|| (kind==='html'?'source.html':'source.docx'));
  return db.tx(async tx=>{
    await requireRole(tx,actor.tenant,actor.id,roles);
    const input={...data,title:data.title||filename.replace(/\.[^.]+$/,''),filename,contentBase64:data.contentBase64??data.base64};
    if(data.requestKey)input.requestKey='kb:'+nonempty(data.requestKey,'requestKey',115);
    const imp=await createImport(tx,actor.id,input);
    await tx.query('INSERT INTO kb_staged_import(import_id) VALUES ($1) ON CONFLICT DO NOTHING',[imp.id]);
    const job=await one(tx,'SELECT * FROM job WHERE id=$1 FOR UPDATE',[imp.jobId]);
    if(job.state!=='done'){
      const result=await runIntakeJob(tx,'import',job.payload,undefined,false);
      await tx.query("UPDATE job SET state='done',attempts=attempts+1,result=$2 WHERE id=$1",[job.id,JSON.stringify(result)]);
      await audit(tx,actor.id,'kb-import',imp.id,{kind});
    }
    const s=await getSource(tx,imp.id),firstHeading=s.blocks.find(b=>b.kind==='heading')?.text;
    return {importId:s.id,title:!data.title && firstHeading?firstHeading.slice(0,200):s.title,source:sourceType(kind),body:await editableHtml(tx,s),warnings:s.warnings};
  });
}

export async function saveKnowledge(db:Db,actor:Editor,id:string|undefined,data:any) {
  const title=nonempty(data.title,'title',200).trim(),category=nonempty(data.category,'category',80),submitted=nonempty(data.body,'body',1_200_000);
  const requestKey=!id?nonempty(data.requestKey||randomUUID(),'requestKey',128):'';
  const digest=fingerprint(title,category,submitted,data.importId||'');
  let titleChanged=false;
  const saved=await db.tx(async tx=>{
    await requireRole(tx,actor.tenant,actor.id,roles);
    const tag=(await tx.query('SELECT code FROM kb_category WHERE name=$1 FOR SHARE',[category])).rows[0];
    expect(tag,422,'请选择目录中的知识分类');
    if(!id){
      await tx.query('SELECT pg_advisory_xact_lock(hashtext($1))',['kb-create/'+actor.id+'/'+requestKey]);
      const existing=(await tx.query('SELECT * FROM kb_creation_request WHERE actor=$1 AND request_key=$2',[actor.id,requestKey])).rows[0];
      if(existing){expect(existing.payload_hash===digest,409,'同一创建请求已用于其他知识');return readKnowledge(tx,existing.knowledge_id)}
    }
    const article=id?await one(tx,'SELECT * FROM kb_article WHERE id=$1 AND deleted_at IS NULL FOR UPDATE',[id]):null;
    const prior=article?await one(tx,'SELECT * FROM kb_revision WHERE knowledge_id=$1 AND revision=$2',[id,article.revision]):null;
    const originalId=data.importId??prior?.original_import_id;
    if(originalId)expect(typeof originalId==='string'&&originalId.length<=128,422,'来源标识无效');
    const last=prior&&prior.original_import_id===originalId?await getSource(tx,prior.source_id):undefined;
    let original=originalId?await getSource(tx,originalId):null;
    const knowledgeId=id||randomUUID();
    if(!original){
      // Preserve the exact authored input independently of the sanitized generation snapshot.
      const staged=await stageKnowledgeImport(tx,actor,{kind:'html',content:submitted,title,filename:'knowledge.html'});
      original=await getSource(tx,staged.importId);
    }
    const clean=knowledgeBody(submitted,original,last);
    if(prior&&prior.title===title&&prior.category_code===tag.code&&clean.body===prior.body_html&&originalId===prior.original_import_id)return readKnowledge(tx,knowledgeId);
    if(article)expect(Number.isSafeInteger(data.revision)&&article.revision===data.revision,409,'知识已被其他编辑更新，请保留当前修改并刷新核对');
    const source=randomUUID(), bytes=Buffer.from(clean.body),object=await storeObject('source',bytes);
    await tx.query(`INSERT INTO knowledge_imports(id,created_by,request_key,kind,title,source_key,source_hash,filename,state,blocks,parser_version)
      VALUES ($1,$2,$3,'html',$4,$5,$6,'knowledge.html','ready',$7,'kb-1')`,[source,actor.id,randomUUID(),title,object.key,object.hash,JSON.stringify(clean.blocks)]);
    const n=article?Number((await one(tx,'SELECT max(revision)+1 AS n FROM kb_revision WHERE knowledge_id=$1',[id])).n):1;
    if(!article)await tx.query('INSERT INTO kb_article(id,title,category,revision,created_by,category_code) VALUES($1,$2,$3,$4,$5,$6)',[knowledgeId,title,category,n,actor.id,tag.code]);
    await writeRevision(tx,{id:knowledgeId,n,source,original:original.id,title,category,kind:original.kind,html:clean.body,blocks:clean.blocks,actor:actor.id});
    if(article){
      await tx.query('UPDATE kb_article SET title=$2,category=$3,revision=$4,category_code=$5,updated_at=now() WHERE id=$1',[id,title,category,n,tag.code]);
      titleChanged=article.title!==title;
    }
    if(!article)await tx.query('INSERT INTO kb_creation_request VALUES($1,$2,$3,$4)',[actor.id,requestKey,digest,knowledgeId]);
    await audit(tx,actor.id,article?'kb-revise':'kb-create',knowledgeId,{revision:n,sourceId:source,originalImportId:original.id});
    return readKnowledge(tx,knowledgeId);
  });
  if(titleChanged)releaseEvents.emit('published',db);
  return saved;
}
export async function knowledgeVisibility(db:Db,actor:Editor,id:string,enabled:boolean){
  expect(typeof enabled==='boolean',422,'启用状态无效');
  return db.tx(async tx=>{
    await requireRole(tx,actor.tenant,actor.id,['admin']);const a=await one(tx,'SELECT status FROM kb_article WHERE id=$1 AND deleted_at IS NULL FOR UPDATE',[id]);
    const status=enabled?'enabled':'disabled';
    if(a.status!==status){await tx.query('UPDATE kb_article SET status=$2,updated_at=now() WHERE id=$1',[id,status]);await audit(tx,actor.id,'kb-visibility',id,{status})}
    return readKnowledge(tx,id);
  });
}
type ReservedConfig={url:string,auth:'none'|'bearer'|'key',credential:string};
const currentConfig=(s:AdminSettings)=>s.readSecret<ReservedConfig>('knowledge-api')??{url:'',auth:'bearer',credential:''};
const displayConfig=(v:ReservedConfig)=>({url:v.url,auth:v.auth,enabled:false,hasCredential:!!v.credential});
async function saveConfig(db:Db,actor:Editor,s:AdminSettings,body:any){
  return db.tx(async tx=>{
    await requireRole(tx,actor.tenant,actor.id,['admin']);await tx.query("SELECT pg_advisory_xact_lock(hashtext('kb/api-config'))");
    const old=currentConfig(s);
    expect(body.enabled===undefined||body.enabled===false,422,'企业知识库 API 暂未启用');
    expect(typeof body.url==='string'&&body.url.length<=2048,422,'服务地址无效');const address=body.url.trim();
    if(address){let url:URL;try{url=new URL(address)}catch{throw new HttpError(422,'请填写 HTTPS 服务地址')}
      expect(url.protocol==='https:'&&!url.username&&!url.password&&!url.search&&!url.hash,422,'请填写不含凭据或查询参数的 HTTPS 服务地址')}
    expect(['none','bearer','key'].includes(body.auth),422,'鉴权方式无效');
    expect(body.credential===undefined||typeof body.credential==='string'&&body.credential.length<=4096,422,'访问凭据无效');
    expect(body.clearCredential===undefined||typeof body.clearCredential==='boolean',422,'清除凭据选项无效');
    const value={url:address,auth:body.auth,credential:body.auth==='none'||body.clearCredential?'':body.credential||old.credential};
    await audit(tx,actor.id,'kb-configure-api','knowledge-api',{auth:value.auth,enabled:false});
    s.writeSecret('knowledge-api',value);return displayConfig(value);
  });
}
type Identity={authorize:(req:IncomingMessage,roles:string[],write:boolean)=>Promise<Editor>};
export async function handleAdminKnowledge(db:Db,settings:AdminSettings,identity:Identity,req:IncomingMessage,res:ServerResponse,url:URL,jsonBody:(req:IncomingMessage,limit:number)=>Promise<any>){
  const base='/admin/api/knowledge',path=url.pathname,config=path==='/admin/api/settings/knowledge-api';
  if(!config&&path!==base&&!path.startsWith(base+'/'))return false;
  const parts=path.slice(base.length+1).split('/').filter(Boolean);
  const [id,action]=parts,method=req.method||'GET';
  const editor=await identity.authorize(req,config||action==='visibility'||action==='delete-impact'||method==='DELETE'?['admin']:roles,method!=='GET');
  let result:unknown,code=200;
  if(config&&method==='GET')result=displayConfig(currentConfig(settings));
  else if(config&&method==='POST')result=await saveConfig(db,editor,settings,await jsonBody(req,8192));
  else if(config)throw new HttpError(405,'不支持的设置操作');
  else if(method==='GET'&&id==='media'&&parts.length===3){
    const original=await getSource(db,parts[1]);expect(original.blocks.some(b=>b.assetId===parts[2]||b.posterAssetId===parts[2]),404,'知识原文未引用素材');
    const image=await readMedia(db,parts[2],false);res.writeHead(200,{'Content-Type':image.mime,'Content-Length':image.bytes.length}).end(image.bytes);return true;
  }else if(method==='GET'&&id==='by-import'&&parts.length===2){
    const find=async()=> (await db.query('SELECT knowledge_id AS id FROM kb_revision r JOIN kb_article a ON a.id=r.knowledge_id WHERE a.deleted_at IS NULL AND (source_id=$1 OR original_import_id=$1) ORDER BY (source_id=$1) DESC,r.revision LIMIT 1',[action])).rows[0];
    let found=await find();if(!found){await initializeKnowledge(db);found=await find()}expect(found,404,'此原文尚未保存为知识');result=found;
  }else if(method==='GET'&&!id)result=await listKnowledge(db,url.searchParams);
  else if(method==='GET'&&id&&parts.length===1)result=await readKnowledge(db,id);
  else if(method==='GET'&&id&&action==='revisions'&&parts.length===2){
    const {rows}=await db.query(`SELECT ${historyFields} FROM kb_revision WHERE knowledge_id=$1 AND EXISTS(SELECT FROM kb_article WHERE id=$1 AND deleted_at IS NULL) ORDER BY revision DESC`,[id]);
    expect(rows.length,404,'未找到知识');result=rows;
  }
  else if(method==='GET'&&id&&action==='revisions'&&parts.length===3)result=await one(db,`SELECT ${historyFields},body_html AS body FROM kb_revision WHERE knowledge_id=$1 AND revision=$2 AND EXISTS(SELECT FROM kb_article WHERE id=$1 AND deleted_at IS NULL)`,[id,positive(parts[2],1,2147483647)]);
  else if(method==='GET'&&id&&action==='delete-impact'&&parts.length===2)result=await knowledgeDeleteImpact(db,editor,id);
  else if(method==='DELETE'&&id&&parts.length===1)result=await deleteKnowledge(db,editor,id,(await jsonBody(req,2048))?.token);
  else if(method==='POST'&&id==='import'&&parts.length===1)result=await stageKnowledgeImport(db,editor,await jsonBody(req,16*1024*1024));
  else if(method==='POST'&&!id){result=await saveKnowledge(db,editor,undefined,await jsonBody(req,4*1024*1024));code=201}
  else if(method==='PATCH'&&id&&parts.length===1)result=await saveKnowledge(db,editor,id,await jsonBody(req,4*1024*1024));
  else if(method==='PATCH'&&id&&action==='visibility'&&parts.length===2)result=await knowledgeVisibility(db,editor,id,(await jsonBody(req,2048)).enabled);
  else throw new HttpError(404,'未找到知识接口');
  res.writeHead(code,{'Content-Type':'application/json; charset=utf-8'}).end(JSON.stringify(result));return true;
}
