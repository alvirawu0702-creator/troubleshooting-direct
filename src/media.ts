import { createHash, randomUUID } from 'node:crypto'
import { promises as fs } from 'node:fs'
import { resolve, dirname, isAbsolute } from 'node:path'
import { lookup } from 'node:dns/promises'
import http from 'node:http'
import https from 'node:https'
import type { Db } from './db.ts'

const MAX_MEDIA = 24 * 1024 * 1024
export function fault(status: number, message: string) {
  return Object.assign(new Error(message), {status})
}
export function digest(bytes: Buffer) {
  return createHash('sha256').update(bytes).digest('hex')
}
export function decodeBase64(text: unknown, limit: number): Buffer {
  if (typeof text !== 'string' || !text || text.length > 4 * Math.ceil(limit/3) || text.length % 4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(text)) throw fault(422, '文件编码或体积不符合要求')
  const bytes = Buffer.from(text, 'base64')
  if (bytes.length > limit || bytes.toString('base64') !== text) throw fault(422, '文件编码或体积不符合要求')
  return bytes
}
let client: any
async function s3() {
  const sdk = await import('@aws-sdk/client-s3')
  client ??= new sdk.S3Client({region:process.env.AWS_REGION || 'us-east-1', endpoint:process.env.S3_ENDPOINT, forcePathStyle: Boolean(process.env.S3_ENDPOINT)})
  return {sdk, client}
}
export async function storeObject(partition: 'source'|'internal'|'owner', bytes: Buffer) {
  const hash = digest(bytes)
  const key = partition + '/' + hash + '/original'
  if (process.env.S3_BUCKET) {
    const {sdk,client} = await s3()
    await client.send(new sdk.PutObjectCommand({Bucket:process.env.S3_BUCKET, Key:key, Body:bytes}))
  } else {
    if (process.env.NODE_ENV === 'production' && !isAbsolute(process.env.OBJECT_DIR || '')) throw fault(503, '请配置私有 S3 存储或持久卷目录')
    const path = resolve(process.env.OBJECT_DIR || '.data/objects',key)
    await fs.mkdir(dirname(path),{recursive:true})
    const tmp = path+'.'+randomUUID()+'.tmp'
    try {
      await fs.writeFile(tmp,bytes,{mode:0o600,flag:'wx'})
      await fs.rename(tmp,path)
    } finally { await fs.rm(tmp,{force:true}) }
  }
  return {key,hash}
}
export async function loadObject(key: string, hash: string) {
  if (!/^(source|internal|owner)\/[a-f0-9]{64}\/original$/.test(key) || key.split('/')[1] !== hash) throw fault(503,'存储标识不匹配')
  let bytes: Buffer
  if (process.env.S3_BUCKET) {
    const {sdk,client} = await s3()
    const res = await client.send(new sdk.GetObjectCommand({Bucket:process.env.S3_BUCKET,Key:key}))
    if (!res.Body || !res.ContentLength || res.ContentLength > MAX_MEDIA) throw fault(503,'对象不可用')
    bytes=Buffer.from(await res.Body.transformToByteArray())
  } else {
    if (process.env.NODE_ENV === 'production' && !isAbsolute(process.env.OBJECT_DIR || '')) throw fault(503,'私有存储未配置')
    const path=resolve(process.env.OBJECT_DIR || '.data/objects',key)
    if ((await fs.stat(path)).size > MAX_MEDIA) throw fault(503,'对象超出读取限制')
    bytes=await fs.readFile(path)
  }
  if (digest(bytes)!==hash) throw fault(503,'对象完整性校验失败')
  return bytes
}
export function webUrl(value: unknown) {
  let url: URL
  try { url = new URL(String(value)) } catch { throw fault(422,'媒体地址无效') }
  if (!['http:','https:'].includes(url.protocol) || url.username || url.password || (url.port && !['80','443'].includes(url.port)) || url.href.length>2048) throw fault(422,'仅支持标准公网 HTTP(S) 地址')
  return url
}
export const isHostedVideo=(url:URL)=>/(?:^|\.)(youtube\.com|youtube-nocookie\.com|youtu\.be|vimeo\.com|bilibili\.com)$/.test(url.hostname)
export const videoFrameSources='https://www.youtube-nocookie.com https://player.vimeo.com https://player.bilibili.com'
export async function publicTarget(url: URL, resolveHost = lookup) {
  const {default:ipaddr} = await import('ipaddr.js')
  const host = url.hostname.replace(/^\[|\]$/g,'')
  const addrs = ipaddr.isValid(host) ? [{address:host, family:ipaddr.parse(host).kind()==='ipv4'?4:6}] : await resolveHost(host, {all:true,verbatim:true})
  if (!addrs.length || addrs.some(({address})=>{
    const ip=ipaddr.parse(address)
    if (ip.range() !== 'unicast') return true
    if (ip.kind()==='ipv6') return !ip.match(ipaddr.parse('2000::') as any,3) || ip.match(ipaddr.parse('2001::') as any,23) || ip.match(ipaddr.parse('3fff::') as any,20)
    return ip.match(ipaddr.parse('192.88.99.0') as any,24)
  })) throw fault(422,'素材目标不在允许访问的公网地址范围')
  return addrs[0]
}
// Each hop uses a fresh socket pinned to the verified address. TLS checks the original hostname.
type Pinned = {address:string,family:number}
function pinnedRequest(url:URL,verified:Pinned,deadline:number):Promise<http.IncomingMessage> {
  return new Promise((ok,fail)=>{
    const request=(url.protocol==='https:'?https:http).get(url,{
      agent:false, family:verified.family, signal:AbortSignal.timeout(Math.max(1,deadline-Date.now())),
      lookup:(_host,options,cb)=>options.all ? cb(null,[verified] as any) : cb(null,verified.address,verified.family)
    },ok)
    request.on('error',fail)
  })
}
export async function downloadPublicMedia(input:string, verify=publicTarget, request=pinnedRequest):Promise<Buffer> {
  let url=webUrl(input)
  const deadline=Date.now()+12000
  for (let hop=0;hop<4;hop++) {
    let timer:NodeJS.Timeout|undefined
    const timeout=new Promise<never>((_ok,fail)=>{timer=setTimeout(()=>fail(fault(422,'素材读取超时')),Math.max(1,deadline-Date.now()))})
    const verified=await Promise.race([verify(url),timeout]).finally(()=>clearTimeout(timer))
    if (Date.now()>=deadline) throw fault(422,'素材读取超时')
    const res=await request(url,verified,deadline)
    if ([301,302,303,307,308].includes(res.statusCode || 0)) {
      res.destroy()
      if (!res.headers.location) throw fault(422,'重定向缺少目标')
      url=webUrl(new URL(res.headers.location,url).href)
      continue
    }
    if (res.statusCode!==200 || !/^(image\/(png|jpeg|webp)|video\/mp4)(?:;|$)/i.test(res.headers['content-type'] || '') || Number(res.headers['content-length'])>MAX_MEDIA) {
      res.destroy()
      throw fault(422,'媒体类型、大小或响应状态无效')
    }
    const chunks:Buffer[]=[]
    let size=0
    for await(const chunk of res) {
      size+=chunk.length
      if (size>MAX_MEDIA) { res.destroy(); throw fault(422,'媒体超过大小限制') }
      chunks.push(Buffer.from(chunk))
    }
    return Buffer.concat(chunks)
  }
  throw fault(422,'媒体重定向过多')
}
export async function fetchMedia(input:string):Promise<Buffer> {
  const endpoint=process.env.MEDIA_FETCHER_URL
  const token=process.env.MEDIA_FETCHER_TOKEN
  if (!endpoint && process.env.NODE_ENV!=='production') return downloadPublicMedia(input)
  if (!endpoint || !token) throw fault(503,'隔离的素材下载服务尚未配置')
  const res=await fetch(endpoint,{method:'POST',redirect:'error',signal:AbortSignal.timeout(15000),
    headers:{authorization:'Bearer '+token,'content-type':'application/json'},body:JSON.stringify({url:webUrl(input).href})})
  const size=Number(res.headers.get('content-length'))
  if (!res.ok || !res.body || !Number.isSafeInteger(size) || size<1 || size>MAX_MEDIA) {
    await res.body?.cancel()
    throw fault(422,'素材未通过下载检查')
  }
  let received=0
  const chunks:Buffer[]=[]
  for await (const chunk of res.body as any) {
    received+=chunk.length
    if (received>size) throw fault(422,'下载数据超限')
    chunks.push(Buffer.from(chunk))
  }
  if (received!==size) throw fault(422,'素材下载不完整')
  return Buffer.concat(chunks)
}
type Box={tag:string,start:number,end:number}
function boxes(data:Buffer,start:number,end:number) {
  const result:Box[]=[]
  while(start<end) {
    if (end-start<8 || result.length>5000) throw fault(422,'视频容器损坏')
    let length=data.readUInt32BE(start)
    const tag=data.toString('ascii',start+4,start+8)
    let header=8
    if (length===1) {
      if (end-start<16) throw fault(422,'视频容器损坏')
      length=Number(data.readBigUInt64BE(start+8));header=16
    } else if (!length) length=end-start
    if (!Number.isSafeInteger(length) || length<header || length>end-start) throw fault(422,'视频容器损坏')
    result.push({tag,start:start+header,end:start+length})
    start+=length
  }
  return result
}
function inspectVideo(data:Buffer) {
  const top=boxes(data,0,data.length)
  const moov=top.find(b=>b.tag==='moov')
  if (!moov || !top.some(b=>b.tag==='mdat' && b.end>b.start)) throw fault(422,'视频缺少轨道或画面数据')
  for(const trak of boxes(data,moov.start,moov.end).filter(b=>b.tag==='trak')) {
    const children=boxes(data,trak.start,trak.end)
    const mdia=children.find(b=>b.tag==='mdia'),tkhd=children.find(b=>b.tag==='tkhd')
    if (!mdia || !tkhd) continue
    const hdlr=boxes(data,mdia.start,mdia.end).find(b=>b.tag==='hdlr')
    if (!hdlr || hdlr.end-hdlr.start<12 || data.toString('ascii',hdlr.start+8,hdlr.start+12)!=='vide') continue
    const offset=data[tkhd.start]===0 ? 76 : data[tkhd.start]===1 ? 88 : -1
    if (offset<0 || tkhd.end-tkhd.start<offset+8) continue
    const width=Math.ceil(data.readUInt32BE(tkhd.start+offset)/65536)
    const height=Math.ceil(data.readUInt32BE(tkhd.start+offset+4)/65536)
    if (width>0 && height>0 && width<=8192 && height<=8192 && width*height<=30_000_000) return {mime:'video/mp4',width,height}
  }
  throw fault(422,'未找到支持的可视视频轨道')
}
async function inspect(bytes:Buffer) {
  if (bytes.length>=16 && bytes.toString('ascii',4,8)==='ftyp' && /^(isom|mp4[12]|avc1|iso[2-9]|M4V )$/.test(bytes.toString('ascii',8,12))) return inspectVideo(bytes)
  const {default:sharp}=await import('sharp')
  try {
    const image=sharp(bytes,{limitInputPixels:30_000_000,failOn:'warning'})
    const info=await image.metadata()
    if (!['jpeg','png','webp'].includes(info.format || '') || !info.width || !info.height || (info.pages || 1)>1) throw Error()
    await image.clone().stats()
    return {mime: 'image/'+info.format,width:info.width,height:info.height}
  } catch { throw fault(422,'仅支持可解码的 PNG、JPEG、WebP 静态图和 MP4 视频') }
}
export async function persistMedia(db:Db,actor:string,bytes:Buffer,metadata:{filename:string;source:string;audience:'internal'|'owner';rights:string;alt:string}) {
  let info=await inspect(bytes)
  if (metadata.audience==='owner' && info.mime.startsWith('image/')) {
    // Keep the private original for review. The owner rendition has normalized orientation and no source EXIF.
    const original=await storeObject('internal',bytes)
    const {default:sharp}=await import('sharp')
    const {data,info:rendered}=await sharp(bytes,{limitInputPixels:30_000_000}).rotate()
      .resize({width:1600,height:1600,fit:'inside',withoutEnlargement:true}).webp({quality:87}).toBuffer({resolveWithObject:true})
    metadata={...metadata,source:metadata.source+'#sha256='+original.hash}
    bytes=data;info={mime:'image/webp',width:rendered.width,height:rendered.height}
  }
  const {key,hash}=await storeObject(metadata.audience,bytes)
  const id=randomUUID()
  await db.query('INSERT INTO media_versions(id,object_key,sha256,mime,byte_length,width,height,filename,alt,audience,rights,source,created_by) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)',[id,key,hash,info.mime,bytes.length,info.width,info.height,metadata.filename,metadata.alt,metadata.audience,metadata.rights,metadata.source,actor])
  return {id,sha256:hash,...info}
}
export async function createMedia(db:Db,actor:string,body:any) {
  if (!body || !['internal','owner'].includes(body.audience) || typeof body.alt!=='string' || body.alt.length>500 || typeof body.rights!=='string' || body.rights.length>2000 || (body.audience==='owner' && !body.rights.trim())) throw fault(422,'请填写素材用途、说明及面向目标受众的授权依据')
  if ([body.url,body.contentBase64,body.sourceAssetId].filter(Boolean).length!==1) throw fault(422,'请选择一个素材来源')
  const metadata={filename:String(body.filename || 'media').slice(0,240),source:String(body.url || body.sourceAssetId || 'upload'),alt:body.alt,rights:body.rights.trim(),audience:body.audience}
  const bytes=body.url ? await fetchMedia(body.url) : body.sourceAssetId ? (await readMedia(db,body.sourceAssetId,false)).bytes : decodeBase64(body.contentBase64,MAX_MEDIA)
  return persistMedia(db,actor,bytes,metadata)
}
export async function readMedia(db:Db,id:string,publicAudience:boolean) {
  const {rows}=await db.query('SELECT * FROM media_versions WHERE id=$1',[id])
  const m=rows[0]
  if (!m || (publicAudience && (m.audience!=='owner' || !m.rights))) throw fault(404,'素材不可用')
  return {bytes:await loadObject(m.object_key,m.sha256),mime:String(m.mime),sha256:String(m.sha256)}
}
export async function ownerMediaIds(db:Db,refs:readonly {assetId:string}[]) {
  const result=new Set<string>()
  for (const id of new Set(refs.map(ref=>ref.assetId))) {
    try { await readMedia(db,id,true); result.add(id) } catch { /* An unavailable object must hide its dependent operation. */ }
  }
  return result
}




