import { posix } from 'node:path'
import { fault, isHostedVideo, webUrl } from './media.ts'
import {child, wordParagraphLayout, type WordPosition} from './word-layout.ts'
import {sourceMediaItem} from './source-media.ts'

export type Block = {id:string, kind:'paragraph'|'heading'|'image'|'video'|'link', text:string, url?:string, assetId?:string, posterUrl?:string, posterAssetId?:string, pending?:boolean, word?:WordPosition, generatedMarker?:string, list?:{ordered:boolean}}
export const WORD_PARSER_VERSION='1.4'
export type ParseResult = {blocks:Block[], warnings:string[]}
type Embedded = (bytes:Buffer,name:string,alt:string)=>Promise<string>

function collector():ParseResult & {add:(kind:Block['kind'],value:string,extra?:Partial<Block>)=>void} {
  const blocks: Block[]=[]
  const warnings:string[]=[]
  return {blocks,warnings,add(kind,value,extra={}) {
    const text=value.replace(/\s+/gu,' ').trim()
    if (!text && kind!=='image') return
    if (blocks.length>=4000 || text.length>20000) throw fault(422,'原文块数或单块长度超过上限')
    blocks.push({id:'b'+(blocks.length+1),kind,text,...extra})
  }}
}
export function parseText(text:string):ParseResult {
  const out=collector()
  for (const line of text.split(/\r?\n/)) out.add('paragraph',line)
  return {blocks:out.blocks,warnings:out.warnings}
}
function link(value:string|undefined) {
  try { return value ? webUrl(value).href : undefined } catch { return undefined }
}
// Only a picture inside the same linked element or Word drawing can be its cover.
function keepVideoCover(group:Block[]) {
  const images=group.filter(b=>b.kind==='image')
  if(images.length!==1)return
  const clips=group.filter(b=>{
    const kind=sourceMediaItem(b)?.kind
    return kind==='video' || kind==='video-page'
  })
  if(clips.length!==1)return
  const [cover]=images
  if(cover.assetId)clips[0].posterAssetId=cover.assetId
  else if(cover.url?.startsWith('https://'))clips[0].posterUrl=cover.url
}
export async function parseHtml(source:string):Promise<ParseResult> {
  const {parseFragment}=await import('parse5')
  const tree=parseFragment(source)
  const out=collector()
  let pending=''
  let kind:'heading'|'paragraph'='paragraph'
  let orderedList=false,itemStart=false
  const flush=()=>{
    if(pending.trim()){out.add(kind,pending,itemStart?{list:{ordered:orderedList}}:{});itemStart=false}
    pending=''
  }
  function visit(node:any,depth:number) {
    if (depth>100) throw fault(422,'HTML 嵌套过深')
    const tag=node.tagName
    const attr=(k:string)=>node.attrs?.find((a:any)=>a.name===k)?.value
    if(tag==='iframe') {
      const url=link(attr('src'))
      // Preserve the source address of a hosted video. Never copy frame HTML into a step.
      if(url && isHostedVideo(new URL(url))) {
        flush();out.add('link',attr('title') || '原文视频',{url})
      }
      return
    }
    if (['script','style','object','embed','svg','math','nav','menu','form','header','footer','aside','template','noscript'].includes(tag)) return
    if (node.nodeName==='#text') { pending+=node.value; return }
    if (tag==='img' || tag==='video') {
      flush()
      const source=node.childNodes?.find((n:any)=>n.tagName==='source' && n.attrs?.some((a:any)=>a.name==='src' && link(a.value)))
      const url=link(attr('src')) || link(source?.attrs?.find((a:any)=>a.name==='src')?.value)
      const poster=tag==='video' ? link(attr('poster')) : undefined
      out.add(tag==='img'?'image':'video',attr('alt') || attr('title') || (tag==='img'?'图片':'视频'),
        {url,pending:true,...(poster?.startsWith('https://') && {posterUrl:poster})})
      return
    }
    if (tag==='a' && link(attr('href'))) {
      flush()
      const from=out.blocks.length
      for (const child of node.childNodes || []) visit(child,depth+1)
      out.add('link',pending || '教程链接',{url:link(attr('href'))}); pending=''
      keepVideoCover(out.blocks.slice(from))
      return
    }
    const boundary=/^(p|h[1-6]|div|section|article|blockquote|li|tr|t[dh]|br)$/.test(tag || '')
    const previous=kind,priorList=orderedList,priorItem=itemStart
    if(tag==='ol'||tag==='ul'){flush();orderedList=tag==='ol'}
    if (boundary) {flush(); kind=/^h[1-6]$/.test(tag)?'heading':'paragraph'}
    if(tag==='li')itemStart=true
    for (const child of node.childNodes || []) visit(child,depth+1)
    if (boundary) {flush();kind=previous}
    if(tag==='li')itemStart=false
    if(tag==='ol'||tag==='ul'){orderedList=priorList;itemStart=priorItem}
  }
  visit(tree,0);flush()
  return {blocks:out.blocks,warnings:out.warnings}
}

async function unzip(bytes:Buffer):Promise<Map<string,Buffer>> {
  const {default:yauzl}=await import('yauzl')
  return new Promise((ok,fail)=>{
    yauzl.fromBuffer(bytes,{lazyEntries:true,strictFileNames:true,validateEntrySizes:true},(err,zip)=>{
      if (err || !zip) return fail(fault(422,'无效的 Word 文件'))
      const entries=new Map<string,Buffer>()
      const seen=new Set<string>()
      let declared=0,actual=0,done=false
      function reject() {
        if (done) return
        done=true; zip?.close(); fail(fault(422,'Word 文件内容或解压规模不受支持'))
      }
      zip.on('error',reject)
      zip.on('end',()=>{if (!done) { done=true;ok(entries) }})
      zip.on('entry',entry=>{
        const name=entry.fileName
        declared+=entry.uncompressedSize
        if (seen.has(name) || declared>32*1024*1024 || entry.uncompressedSize>12*1024*1024 || (entry.generalPurposeBitFlag&1)) return reject()
        seen.add(name)
        if (!['[Content_Types].xml','word/document.xml','word/numbering.xml','word/styles.xml','word/_rels/document.xml.rels'].includes(name) && !/^word\/media\/[^/]+$/.test(name)) {zip.readEntry();return}
        zip.openReadStream(entry,(err,stream)=>{
          if (err || !stream) return reject()
          const chunks:Buffer[]=[]
          let size=0
          stream.on('error',reject)
          stream.on('data',(chunk:Buffer)=>{
            size+=chunk.length;actual+=chunk.length
            if (actual>32*1024*1024 || size>entry.uncompressedSize) {stream.destroy();reject();return}
            chunks.push(chunk)
          })
          stream.on('end',()=>{
            if (done) return
            if (size!==entry.uncompressedSize) return reject()
            entries.set(name,Buffer.concat(chunks));zip.readEntry()
          })
        })
      })
      if (zip.entryCount>1500) return reject()
      zip.readEntry()
    })
  })
}
export async function parseDocx(bytes:Buffer, putImage:Embedded):Promise<ParseResult> {
  const files=await unzip(bytes)
  const {XMLParser, XMLValidator}=await import('fast-xml-parser')
  const parser=new XMLParser({preserveOrder:true,ignoreAttributes:false,attributeNamePrefix:'',parseTagValue:false,trimValues:false,processEntities:true})
  function parse(name:string):any[] {
    const source=files.get(name)?.toString('utf8')
    if (!source || /<!DOCTYPE|<!ENTITY/i.test(source) || XMLValidator.validate(source)!==true) throw fault(422,'Word XML 无效或包含不支持的声明')
    return parser.parse(source)
  }
  const rels=new Map<string,{url?:string,file?:string}>()
  function scan(nodes:any[],action:(tag:string,attr:any)=>void,depth=0) {
    if (depth>120) throw fault(422,'Word XML 嵌套过深')
    for (const item of nodes) {
      const tag=Object.keys(item).find(k=>k!==':@')!
      action(tag,item[':@'] || {})
      if (Array.isArray(item[tag])) scan(item[tag],action,depth+1)
    }
  }
  let recognized=false
  scan(parse('[Content_Types].xml'),(tag,a)=>{
    if (tag==='Override' && a.PartName==='/word/document.xml' && a.ContentType==='application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml') recognized=true
  })
  if (!recognized) throw fault(422,'仅支持普通 .docx 正文')
  if (files.has('word/_rels/document.xml.rels')) scan(parse('word/_rels/document.xml.rels'),(tag,a)=>{
    if (tag!=='Relationship' || !a.Id || typeof a.Target!=='string') return
    const file=posix.normalize(posix.join('word',a.Target))
    rels.set(a.Id,a.TargetMode==='External'?{url:link(a.Target)}:{file})
  })
  const out=collector()
  const layout=wordParagraphLayout(files.has('word/numbering.xml')?parse('word/numbering.xml'):[],
    files.has('word/styles.xml')?parse('word/styles.xml'):[])
  let paragraph=0,tableCount=0
  let drawingCaption=''
  let table:{id:number,row:number,column:number}|undefined
  let cell:WordPosition['cell']
  let current:ReturnType<typeof layout>|undefined
  let pending=''
  let kind:'heading'|'paragraph'='paragraph'
  function add(kind:Block['kind'],text:string,extra:Partial<Block>={}) {
    const marked=current && current.prefix && text.trim() && kind!=='image' && kind!=='video'
    const marker=marked?current!.prefix:''
    const value=marked ? marker+' '+text : text
    if(marked) current!.prefix=''
    out.add(kind,value,{...extra,...(current && {word:current.position}),...(current?.position.list && {generatedMarker:marker})})
  }
  const flush=()=>{add(kind,pending);pending=''}
  const cache=new Map<string,string>()
  async function walk(nodes:any[],depth:number) {
    if (depth>120) throw fault(422,'Word XML 嵌套过深')
    for (const item of nodes) {
      const tag=Object.keys(item).find(k=>k!==':@')!
      const attrs=item[':@'] || {}
      const children=item[tag]
      if (tag==='w:drawing') {
        const previous=drawingCaption
        const from=out.blocks.length
        drawingCaption=''
        scan(children,(t,a)=>{
          if(!drawingCaption && (t==='wp:docPr' || t==='pic:cNvPr')) drawingCaption=String(a.descr || a.title || '').trim().slice(0,500)
        },depth+1)
        await walk(children,depth+1)
        keepVideoCover(out.blocks.slice(from))
        drawingCaption=previous;continue
      }
      if (tag==='w:tbl') {
        const outerTable=table,outerCell=cell
        table={id:++tableCount,row:0,column:0};cell=undefined
        await walk(children,depth+1)
        table=outerTable;cell=outerCell;continue
      }
      if (tag==='w:tr' && table) {
        const before=Number(child(child(children,'w:trPr')?.['w:trPr'],'w:gridBefore')?.[':@']?.['w:val'])
        table.row++;table.column=Number.isSafeInteger(before) && before>0 ? before:0
      }
      if (tag==='w:tc' && table) {
        const n=Number(child(child(children,'w:tcPr')?.['w:tcPr'],'w:gridSpan')?.[':@']?.['w:val'])
        const span=Number.isSafeInteger(n) && n>0 ? n:1
        cell={table:table.id,row:table.row,column:table.column+1,span};table.column+=span
        await walk(children,depth+1);cell=undefined;continue
      }
      if (tag==='w:p') {
        flush()
        const outer=current,outerKind=kind
        current=layout(children,++paragraph,cell);kind=current.position.headingLevel?'heading':'paragraph'
        await walk(children,depth+1);flush()
        current=outer;kind=outerKind;continue
      }
      if (tag==='w:t') {pending+=children.map((c:any)=>c['#text'] ?? '').join('');continue}
      if (tag==='w:tab') {pending+=' ';continue}
      if (tag==='w:br' || tag==='w:cr') {flush();continue}
      if (['w:del','w:instrText','mc:Fallback'].includes(tag)) continue
      if (tag==='wp15:webVideoPr' && attrs.embeddedHtml) {
        flush()
        const {parseFragment}=await import('parse5')
        const embedded=parseFragment(String(attrs.embeddedHtml)).childNodes.find((n:any)=>n.tagName==='iframe') as any
        const url=link(embedded?.attrs?.find((a:any)=>a.name==='src')?.value)
        add('link','原文视频',{url,pending:!url})
        continue
      }
      if (tag==='a:hlinkClick' && rels.get(attrs['r:id'])?.url) {
        flush()
        add('link',attrs.tooltip || '原文链接',{url:rels.get(attrs['r:id'])!.url})
        continue
      }
      if (tag==='a:blip' || tag==='v:imagedata' || tag==='a:videoFile' || tag==='p14:media') {
        flush()
        const video=tag==='a:videoFile' || tag==='p14:media'
        const caption=drawingCaption || (video?'原文视频':'原文插图')
        const rel=rels.get(attrs['r:embed'] || attrs['r:link'] || attrs['r:id'])
        let assetId:string|undefined
        const file=rel?.file
        if (file && /^word\/media\/[^/]+$/.test(file) && files.has(file)) {
          assetId=cache.get(file)
          if (!assetId) {
            try {assetId=await putImage(files.get(file)!,posix.basename(file),caption); cache.set(file,assetId)}
            catch(error) {if ((error as any)?.status!==422) throw error}
          }
        }
        add(video?'video':'image',caption,{assetId,url:rel?.url,pending:!assetId})
        if (!assetId && !rel?.url) out.warnings.push(out.blocks.at(-1)!.id+' '+caption+'待补充')
        continue
      }
      if (tag==='w:hyperlink') flush()
      if (Array.isArray(children)) await walk(children,depth+1)
      if (tag==='w:hyperlink') {
        const url=rels.get(attrs['r:id'])?.url
        add(url?'link':'paragraph',pending || (url?'教程链接':''),url?{url}:{})
        pending=''
      }
    }
  }
  await walk(parse('word/document.xml'),0)
  flush()
  return {blocks:out.blocks,warnings:out.warnings}
}
