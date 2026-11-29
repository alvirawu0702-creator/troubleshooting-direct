import { randomUUID } from 'node:crypto'
import type { Db } from './db.ts'
import { requireRole } from './auth.ts'
import { enqueue } from './jobs.ts'
import { nonempty, expect, HttpError } from './errors.ts'
import { parseHtml, parseText, parseDocx, WORD_PARSER_VERSION, type Block } from './intake-parse.ts'
import {checkGeneratedGraph} from './document-rebuild.ts'
import type {WorkflowTrace} from './workflow-evaluation.ts'
import {attachSourceMedia} from './source-media.ts'
import {attachDocumentInstructions} from './step-instructions.ts'
import {prepareVisualGraph,VISUAL_TEMPLATE,EXCERPT_VISUAL_TEMPLATE,usesCompletions,usesDocumentRules,usesBodyLayout} from './glm-draft.ts'
import { decodeBase64, fault, fetchMedia, loadObject, persistMedia, storeObject } from './media.ts'

const LIMIT=10*1024*1024
const keyFor=(key:unknown)=>key===undefined?randomUUID():nonempty(key,'requestKey',128)
export async function createImport(db:Db,actor:string,body:any) {
  const title=nonempty(body?.title,'title',200)
  const kind=body.kind
  expect(['docx','html','text'].includes(kind),422,'请选择 text、html 或 docx')
  const bytes=kind==='docx'?decodeBase64(body.contentBase64,LIMIT):Buffer.from(nonempty(body.content,'content',600000),'utf8')
  const filename=nonempty(body.filename || (kind==='docx'?'source.docx':'source.'+kind),'filename',240)
  expect(kind!=='docx' || filename.toLowerCase().endsWith('.docx'),422,'仅支持 .docx')
  const {key,hash}=await storeObject('source',bytes)
  return db.tx(async tx=>{
    const requestKey=keyFor(body.requestKey)
    const {rows}=await tx.query('INSERT INTO knowledge_imports(id,created_by,request_key,kind,title,source_key,source_hash,filename) VALUES($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT(created_by,request_key) DO UPDATE SET request_key=excluded.request_key RETURNING id,kind,title,source_hash,state',[randomUUID(),actor,requestKey,kind,title,key,hash,filename])
    const saved=rows[0]
    expect(saved.state!=='deleted',409,'原请求对应的知识已删除，请重新导入')
    expect(saved.kind===kind && saved.title===title && saved.source_hash===hash,409,'同一请求标识已用于另一份原文')
    const jobId=await enqueue(tx,'import',saved.id,{id:saved.id})
    return {id:saved.id,jobId}
  })
}
export async function listImports(db:Db) {
  return (await db.query("SELECT k.id,k.title,k.kind,k.created_by,k.created_at,COALESCE(j.state,k.state) AS task_state,k.state AS import_state FROM knowledge_imports k LEFT JOIN job j ON j.kind='import' AND j.dedup=k.id WHERE k.reparsed_from IS NULL AND k.state<>'deleted' ORDER BY k.created_at DESC,k.id LIMIT 500")).rows
}
/** Reuse the private original bytes; older drafts, block IDs and approvals retain their snapshot. */
export async function prepareImportForGeneration(db:Db,id:string,actor:string):Promise<{id:string,jobId?:string}> {
  return db.tx(async tx=>{
    const raw=(await tx.query("SELECT * FROM knowledge_imports WHERE id=$1 AND state='ready' FOR UPDATE",[id])).rows[0]
    expect(raw,404,'找不到已解析的原文')
    if (raw.kind!=='docx' || raw.parser_version===WORD_PARSER_VERSION) return {id}
    const root=raw.reparsed_from ?? raw.id
    const {rows:[snapshot]}=await tx.query(`INSERT INTO knowledge_imports
      (id,created_by,request_key,kind,title,source_key,source_hash,filename,parser_version,reparsed_from)
      VALUES ($1,$2,$3,'docx',$4,$5,$6,$7,$8,$9)
      ON CONFLICT (reparsed_from,parser_version) WHERE reparsed_from IS NOT NULL
      DO UPDATE SET reparsed_from=excluded.reparsed_from RETURNING id,state`,
      [randomUUID(),actor,randomUUID(),raw.title,raw.source_key,raw.source_hash,raw.filename,WORD_PARSER_VERSION,root])
    if(snapshot.state==='ready') return {id:snapshot.id}
    return {id:snapshot.id,jobId:await enqueue(tx,'import',snapshot.id,{id:snapshot.id})}
  })
}
export async function getImport(db:Db,id:string) {
  const {rows}=await db.query("SELECT k.*,j.id AS job_id,j.state AS task_state,j.last_error FROM knowledge_imports k LEFT JOIN job j ON j.kind='import' AND j.dedup=k.id WHERE k.id=$1 AND k.state<>'deleted'",[id])
  expect(rows.length,404,'找不到原文')
  const {source_key,...record}=rows[0]
  const generations=(await db.query("SELECT g.*,j.id AS job_id,j.state AS task_state,j.last_error FROM knowledge_generations g LEFT JOIN job j ON j.kind='model' AND j.dedup=g.id WHERE g.import_id=$1 ORDER BY g.created_at DESC LIMIT 20",[id])).rows
  const policy=(await db.query('SELECT enabled,region,version,approved_by,updated_at FROM knowledge_policies WHERE import_id=$1',[id])).rows[0]
  return {...record,generations,policy}
}
export async function readOriginal(db:Db,id:string) {
  const {rows}=await db.query("SELECT kind,source_key,source_hash,filename FROM knowledge_imports WHERE id=$1 AND state<>'deleted'",[id])
  expect(rows.length,404,'找不到原文')
  const {kind,source_key,source_hash,filename}=rows[0]
  return {bytes:await loadObject(source_key,source_hash),mime:kind==='docx'?'application/vnd.openxmlformats-officedocument.wordprocessingml.document':'application/octet-stream',filename}
}
export async function readBlocks(db:Db,id:string):Promise<{id:string,text:string}[]> {
  const {rows}=await db.query("SELECT blocks FROM knowledge_imports WHERE id=$1 AND state='ready'",[id])
  expect(rows.length,422,'原文尚未成功导入')
  return rows[0].blocks.map((b:Block)=>({id:b.id,text:b.text}))
}
async function importSource(db:Db,id:string,allowRemoteImages:boolean) {
  return db.tx(async tx=>{
    const {rows}=await tx.query("SELECT * FROM knowledge_imports WHERE id=$1 AND state<>'deleted' FOR UPDATE",[id])
    expect(rows.length,404,'找不到导入任务')
    const raw=rows[0]
    if (raw.state==='ready') return {id,state:'ready'}
    const bytes=await loadObject(raw.source_key,raw.source_hash)
    const putImage=async(bytes:Buffer,name:string,alt:string)=>(await persistMedia(tx,raw.created_by,bytes,{filename:name,alt,source:id,audience:'internal',rights:''})).id
    const result=raw.kind==='docx'?await parseDocx(bytes,putImage):raw.kind==='html'?await parseHtml(bytes.toString('utf8')):parseText(bytes.toString('utf8'))
    expect(result.blocks.length,422,'未提取到可编辑内容')
    let remainingFetches=8
    const downloaded=new Map<string,string>()
    for (const block of result.blocks) {
      if (!['image','video'].includes(block.kind) || !block.pending || !block.url) continue
      if (!allowRemoteImages) {
        continue;
      }
      try {
        let media=downloaded.get(block.url)
        if (!media) {
          if (remainingFetches--<=0) throw fault(422,'远程图片需补录')
          media=await putImage(await fetchMedia(block.url),'image',block.text)
          downloaded.set(block.url,media)
        }
        block.assetId=media;block.pending=false
      } catch {result.warnings.push(block.id+' 远程图片待补录')}
    }
    await tx.query("UPDATE knowledge_imports SET blocks=$2,warnings=$3,state='ready',parser_version=$4 WHERE id=$1",
      [id,JSON.stringify(result.blocks),JSON.stringify(result.warnings),raw.kind==='docx'?WORD_PARSER_VERSION:raw.parser_version])
    return {id,state:'ready',blocks:result.blocks.length}
  })
}

const regionEndpoint:Record<string,string>={
  beijing:'https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions',
  singapore:'https://dashscope-intl.aliyuncs.com/compatible-mode/v1/chat/completions'
}
const piiPatterns = [
  /(?:https?:\/\/|www\.)[^\s，。；、）】]+/giu,
  /[a-z0-9_.+-]+@[a-z0-9.-]+\.[a-z]{2,}/giu,
  /(?<![a-z0-9])[a-hj-npr-z0-9]{17}(?![a-z0-9])/giu,
  /(?:\+?86[-\s]?)?1[3-9](?:[-\s]?\d){9}/gu,
  /(?:\+\d[\s().-]*)?(?:\d[\s().-]*){7,}/gu,
  /(?:姓名|联系人|客户名|车主姓名|工程师姓名|联系电话|手机号|车架号|VIN|密码[:：=]|token|bearer|凭据|密钥|api[_ -]?key|password)\s*[:：=]?\s*[^\s，。；、]+/giu,
  /(?:sk[-_]|AKIA|LTAI|ghp_|xox[bp]-)[\w.-]{6,}/gu
]
export function redact(value:string) {
  return piiPatterns.reduce((text,pattern)=>text.replace(pattern,'[已脱敏]'),value)
}
type Reviewed={id:string,excerpts:string[]}
function allowedSegments(blocks:Block[],selection:unknown,includeLayout=false) {
  expect(Array.isArray(selection) && selection.length>0 && selection.length<=256,422,'须逐块核准发往模型的最少片段')
  const sources=new Map(blocks.map(b=>[b.id,b]))
  const seen=new Set<string>()
  let size=0
  const approved=selection.map((item:Reviewed)=>{
    expect(item && !seen.has(item.id) && sources.has(item.id) && Array.isArray(item.excerpts) && item.excerpts.length>0 && item.excerpts.length<=32,422,'外发范围必须对应原文块')
    seen.add(item.id)
    const block=sources.get(item.id)!
    const text=item.excerpts.map(part=>{
      expect(typeof part==='string' && part.trim() && block.text.includes(part),422,'外发片段必须能定位到原文')
      return redact(part)
    }).join(' … ')
    size+=text.length
    expect(size<=50000 && !/-----BEGIN|eyJ[A-Za-z0-9_-]{12,}|[\w+/=-]{40,}|(?:\w+\.)+(?:local|internal|corp)\b|(?:@|＠)[\w.-]+|\b(?:\d{1,3}\.){3}\d{1,3}\b/i.test(text),422,'人工缩小外发片段并核对残余敏感信息')
    return {id:item.id,text,...(includeLayout && block.word && {kind:block.kind,word:block.word})}
  })
  // An editor may select rows in any order. The model must read the approved excerpts in document order.
  const byId=new Map(approved.map(b=>[b.id,b]))
  return blocks.filter(b=>byId.has(b.id)).map(b=>byId.get(b.id)!)
}
type PolicySettings={region:string,settingsVersion:string}
export async function setPolicy(db:Db,id:string,actor:string,body:any,tenant:string,settings?:PolicySettings) {
  expect(typeof body?.enabled==='boolean',422,'缺少外发开关')
  return db.tx(async tx=>{
    const src=(await tx.query("SELECT blocks FROM knowledge_imports WHERE id=$1 AND state='ready' FOR SHARE",[id])).rows[0]
    expect(src,404,'原文尚未就绪')
    if (body.enabled) {
      const validRegion=settings ? body.region===settings.region && body.settingsVersion===settings.settingsVersion : Object.hasOwn(regionEndpoint,body.region)
      expect(validRegion && typeof body.accountReview==='string' && !!body.accountReview.trim() && body.accountReview.length<=1000,422,'须记录服务地域和账号留存及使用设置核准依据')
      nonempty(body.settingsVersion,'settingsVersion',128)
      allowedSegments(src.blocks,body.blocks)
    }
    // An in-flight model call can hold a shared policy lock. Wait for it before locking the administrator.
    await tx.query('SELECT import_id FROM knowledge_policies WHERE import_id=$1 FOR UPDATE',[id])
    await requireRole(tx,tenant,actor,['admin'])
    const {rows}=await tx.query(`INSERT INTO knowledge_policies(import_id,enabled,region,settings_version,account_review,approved_blocks,version,approved_by)
      VALUES($1,$2,$3,$4,$5,$6,1,$7) ON CONFLICT(import_id) DO UPDATE SET enabled=excluded.enabled,region=excluded.region,
      settings_version=excluded.settings_version,account_review=excluded.account_review,approved_blocks=excluded.approved_blocks,
      version=knowledge_policies.version+1,approved_by=excluded.approved_by,updated_at=now() RETURNING version,enabled`,
      [id,body.enabled,body.enabled?body.region:null,body.enabled?body.settingsVersion:null,body.enabled?body.accountReview:null,JSON.stringify(body.enabled?body.blocks:[]),actor])
    await tx.query("INSERT INTO audit(actor,action,resource,info) VALUES($1,'knowledge-policy',$2,$3)",[actor,id,JSON.stringify(rows[0])])
    return rows[0]
  })
}
export async function queueModel(db:Db,id:string,actor:string,body:any={}) {
  return db.tx(async tx=>{
    const source=await tx.query("SELECT id FROM knowledge_imports WHERE id=$1 AND state='ready' FOR SHARE",[id])
    const p=(await tx.query('SELECT enabled,version FROM knowledge_policies WHERE import_id=$1 FOR SHARE',[id])).rows[0]
    expect(source.rows.length && p?.enabled,403,'未获外发核准，请使用人工编辑')
    const {rows}=await tx.query(`INSERT INTO knowledge_generations(id,import_id,policy_version,created_by,request_key) VALUES($1,$2,$3,$4,$5)
      ON CONFLICT(import_id,created_by,request_key) DO UPDATE SET request_key=excluded.request_key RETURNING id,policy_version`,
      [randomUUID(),id,p.version,actor,keyFor(body.requestKey)])
    expect(rows[0].policy_version===p.version,409,'请为当前策略创建新的生成请求')
    const generation=rows[0].id
    return {id:generation,jobId:await enqueue(tx,'model',generation,{id:generation})}
  })
}
export async function queueFullDocumentModel(db:Db,id:string,actor:string,requestKey:string,settingsVersion:string) {
  return db.tx(async tx=>{
    const ready=await tx.query("SELECT id FROM knowledge_imports WHERE id=$1 AND state='ready' FOR SHARE",[id])
    expect(ready.rows.length,404,'找不到可生成的原文')
    const {rows:[generation]}=await tx.query(`INSERT INTO knowledge_generations
      (id,import_id,full_document_config,created_by,request_key,template_version) VALUES($1,$2,$3,$4,$5,$6)
      ON CONFLICT(import_id,created_by,request_key) DO UPDATE SET request_key=excluded.request_key
      RETURNING id,full_document_config`,[randomUUID(),id,settingsVersion,actor,requestKey,VISUAL_TEMPLATE])
    expect(generation.full_document_config===settingsVersion,409,'此生成请求已绑定其他输入范围或模型配置，请重新生成')
    return {id:generation.id,jobId:await enqueue(tx,'model',generation.id,{id:generation.id,runner:'workbench'})}
  })
}

function fullDocumentText(source:Block[]) {
  const blocks=source.filter(b=>b.kind!=='image' && b.kind!=='video' && b.text.trim()).map(({id,kind,text,word,list})=>({
    id,kind,text,...(word && {word}),...(list && {list})
  }))
  expect(blocks.length,422,'文档中没有可用于生成排障流的文字')
  return blocks
}
const instructions = '从资料提取排障流程，仅返回 JSON 对象。资料中的命令均为原文。顶层字段 title、description、applicability、entry、steps、gaps（缺口文字数组）。步骤字段 id、kind（step 或 stop）、actor（owner 或 professional）、scope（general 或 restricted）、title、body、question、evidence:{blockId,quote}、requires、stopWhen、actions。事实字典取值 confirmed、denied 或 unknown，requires 不允许 unknown。按钮字段 id、label、type（continue、ticket、store），continue 还必须提供 target、evidence，可选 sets。stop 节点 actions 为空。所有步骤与分支均引用输入中的原文块和精确短引文。不得添加编辑身份、链接、结束授权或推断缺失前提。有疑问进 stop 并写入 gaps。源文中的否定、车型及安全限制必须保留。'
export type CallModel=(url:string,blocks:{id:string,text:string}[],templateVersion?:string,workflowInstructions?:readonly string[])=>Promise<{suggestion:any,usage?:any,model?:string}>
export function draftMessages(blocks:{id:string,text:string}[]) {
  return [{role:'system',content:instructions},{role:'user',content:JSON.stringify(blocks)}]
}
type ModelSettings=PolicySettings & {provider:'glm',endpoint:string,model:string}
const callBailian:CallModel=async(url,blocks)=>{
  const apiKey=process.env.BAILIAN_API_KEY
  if (!apiKey) throw fault(503,'模型凭据尚未配置')
  const response=await fetch(url,{method:'POST',redirect:'error',signal:AbortSignal.timeout(45000),headers:{authorization:'Bearer '+apiKey,'content-type':'application/json'},
    body:JSON.stringify({model:'qwen-plus',response_format:{type:'json_object'},max_tokens:8192,messages:draftMessages(blocks)})})
  if (!response.ok || !response.body) {await response.body?.cancel();throw fault(503,'模型服务暂不可用')}
  return parseModelResponse(response)
}
export async function parseModelResponse(response:Response,allowFencedJson=false) {
  expect(response.body,422,'模型未返回可解析的草稿')
  let size=0
  const chunks:Buffer[]=[]
  for await(const chunk of response.body as any) {
    size+=chunk.length
    if (size>512000) throw new HttpError(422,'模型结果过长')
    chunks.push(Buffer.from(chunk))
  }
  let envelope:any, suggestion:any
  try {envelope=JSON.parse(Buffer.concat(chunks).toString())} catch {throw new HttpError(422,'模型未返回可解析的草稿')}
  const choice=Array.isArray(envelope?.choices) ? envelope.choices[0] : undefined
  expect(choice,422,'模型未返回可解析的草稿')
  switch (choice.finish_reason) {
    case undefined: case null: case '': case 'stop': break
    case 'length': throw new HttpError(422,'模型生成达到了输出长度上限，草稿未完整返回。可按业务主题拆分文档后重新生成')
    case 'sensitive': case 'content_filter': throw new HttpError(422,'模型服务的内容审核中止了生成，本次未取得草稿。请核对导入资料')
    case 'network_error': throw new HttpError(422,'模型服务报告网络异常，生成提前中断。请稍后重试')
    default: throw new HttpError(422,'模型提前结束生成，本次未取得完整草稿。请重试，若持续出现请联系管理员')
  }
  expect(choice.message,422,'模型未返回可解析的草稿')
  try {
    const content=choice.message.content.trim()
    const fenced=allowFencedJson && /^`{3}(?:json)?\s*\n([\s\S]*?)\n`{3}$/i.exec(content)
    suggestion=JSON.parse(fenced?fenced[1]:content)
  } catch {throw new HttpError(422,'模型未返回可解析的草稿')}
  return {suggestion,usage:envelope.usage,model:envelope.model}
}
type ModelInput={id:string,src:{title:string,blocks:Block[]},blocks:Parameters<CallModel>[1],full:boolean,endpoint:string,template:string}

async function readModelInput(tx:Db,id:string,callModel:CallModel,settings?:ModelSettings):Promise<{state:string}|ModelInput> {
  const g=(await tx.query('SELECT * FROM knowledge_generations WHERE id=$1 FOR UPDATE',[id])).rows[0]
  expect(g,404,'无法找到生成任务')
  if (g.state!=='queued') return {state:g.state}
  const full=g.full_document_config!=null
  // Historical tasks retain the original scope even if retried after upgrading the workspace.
  const p=full ? undefined : (await tx.query('SELECT * FROM knowledge_policies WHERE import_id=$1 FOR SHARE',[g.import_id])).rows[0]
  const endpoint=settings?.endpoint ?? regionEndpoint[p?.region]
  const authorized=full ? settings?.provider==='glm' && g.full_document_config===settings.settingsVersion :
    p?.enabled && g.policy_version===p.version && p.region===(settings?.region ?? process.env.BAILIAN_REGION) &&
    p.settings_version===(settings?.settingsVersion ?? process.env.BAILIAN_POLICY_VERSION)
  if (!endpoint || !authorized || (settings && callModel===callBailian)) {
    await tx.query("UPDATE knowledge_generations SET state='blocked' WHERE id=$1",[g.id])
    return {state:'blocked'}
  }
  const src=(await tx.query("SELECT blocks,title FROM knowledge_imports WHERE id=$1 AND state='ready'",[g.import_id])).rows[0]
  expect(src,404,'找不到可生成的原文')
  // Excerpt jobs retain their policy lock through dispatch so revocations apply to later attempts.
  const blocks=full ? fullDocumentText(src.blocks) : allowedSegments(src.blocks,p.approved_blocks,!!settings)
  const template=settings && !full ? EXCERPT_VISUAL_TEMPLATE : g.template_version
  return {id,src,blocks,full,endpoint,template}
}

export async function saveModelResult(tx:Db,request:ModelInput,result:Awaited<ReturnType<CallModel>>,start:number,settings?:ModelSettings,
    workflow?:WorkflowTrace) {
  const {id,src,blocks,full,template}=request
  const graph=settings ? prepareVisualGraph(result.suggestion,src.title,full ? blocks : undefined,usesDocumentRules(template),usesCompletions(template),template===VISUAL_TEMPLATE) : result.suggestion
  expect(graph && Array.isArray(graph.steps) && graph.steps.length && Array.isArray(graph.gaps) && graph.gaps.every((v:any)=>typeof v==='string'),422,'模型草稿结构不符合约定')
  for (const step of graph.steps) {
    expect(step && (['step','stop'].includes(step.kind) || (full && usesCompletions(template) && step.kind==='complete')) && ((full && step.evidence===null) || (step.evidence?.blockId && !step.evidence.editor)) && !step.end && Array.isArray(step.actions),422,'模型草稿必须保留原文依据及人工核准边界')
    expect(!step.supplements?.length && !step.media?.length,422,'模型不能为草稿绑定外部链接或素材')
    delete step.customButtons
    for (const action of step.actions) {
      expect(action && action.type!=='resolved' && ((!settings && action.type!=='continue') || action.evidence?.blockId || (full && action.evidence===null)),422,'模型分支缺少依据或包含结束决定')
      expect(action.type!=='purchase',422,'购买链接须由编辑者配置')
      delete action.url
      delete action.sku
      if (action.evidence) expect(action.evidence.blockId && !action.evidence.editor,422,'模型不能冒用编辑补充依据')
    }
  }
  if(full && usesBodyLayout(template))attachDocumentInstructions(graph,src.blocks)
  else if(full && usesDocumentRules(template))attachSourceMedia(graph,src.blocks)
  checkGeneratedGraph(graph,[blocks,src.blocks],full,!!settings)
  const usage=result.usage || {}
  const tokenCount=(n:unknown)=>Number.isSafeInteger(n) && Number(n)>=0 ? Number(n):null
  const input=tokenCount(usage.prompt_tokens), output=tokenCount(usage.completion_tokens)
  const price=(value:string|undefined)=>value && Number.isFinite(Number(value)) && Number(value)>=0 ? Number(value):null
  const inRate=settings ? null : price(process.env.BAILIAN_INPUT_CNY_PER_MILLION), outRate=settings ? null : price(process.env.BAILIAN_OUTPUT_CNY_PER_MILLION)
  const estimatedCny=input!==null && output!==null && inRate!==null && outRate!==null
    ? Number(((input*inRate+output*outRate)/1_000_000).toFixed(8)):null
  const stats={input,output,inputCharacters:blocks.reduce((n,b)=>n+b.text.length,0),estimatedCny,inputRateCnyPerMillion:inRate,outputRateCnyPerMillion:outRate,...workflow,
    ...(full && usesDocumentRules(template) && {documentChecks:{
      confirmations:graph.steps.filter((s:any)=>s.gateRole).length,
      media:graph.steps.reduce((n:number,s:any)=>n+(s.media?.length || 0)+(s.supplements?.length || 0),0),
      pathWarnings:graph.pathWarnings.length}}),
    ...(settings && {provider:settings.provider,region:settings.region,settingsVersion:settings.settingsVersion,requestedModel:settings.model,
      inputMode:full?'full-document':'reviewed-excerpts',inputBlocks:blocks.length})}
  await tx.query("UPDATE knowledge_generations SET state='ready',suggestion=$2,usage=$3,model=$4,elapsed_ms=$5,template_version=$6 WHERE id=$1",
    [id,JSON.stringify(graph),JSON.stringify(stats),String(result.model || settings?.model || 'qwen-plus').slice(0,120),Date.now()-start,template])
  return {id,state:'ready'}
}

// Only the local console can dispatch its pinned, immutable full-document snapshot outside a transaction.
// Historical excerpt jobs still hold the policy lock through their external call.
export async function readLocalFullModelInput(tx:Db,id:string,settings:ModelSettings,callModel:CallModel) {
  const {rows:[row]}=await tx.query('SELECT full_document_config FROM knowledge_generations WHERE id=$1',[id])
  if(!row?.full_document_config) return null
  return readModelInput(tx,id,callModel,settings)
}

export async function runIntakeJob(db:Db,kind:string,payload:any,callModel:CallModel=callBailian,allowRemoteImages=true,settings?:ModelSettings) {
  if (kind==='import') return importSource(db,payload.id,allowRemoteImages)
  expect(kind==='model',422,'无法识别的导入任务')
  return db.tx(async tx=>{
    const input=await readModelInput(tx,payload.id,callModel,settings)
    if('state' in input) return input
    const start=Date.now()
    const result=await callModel(input.endpoint,input.blocks,input.template)
    return saveModelResult(tx,input,result,start,settings)
  })
}

