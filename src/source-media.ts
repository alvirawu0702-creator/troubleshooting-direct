import type {Block} from './intake-parse.ts'
import {isHostedVideo,webUrl} from './media.ts'

export type MediaKind='image'|'video'|'video-page'
export type SourceMedia={blockId:string,title:string,kind:MediaKind,assetId?:string,url?:string,posterUrl?:string,posterAssetId?:string}

export function sourceMediaItem(block:Block):SourceMedia|undefined {
  let url:URL|undefined
  const textUrl=/^https?:\/\/\S+$/i.test(block.text.trim())?block.text.trim():undefined
  const address=block.url || textUrl
  if(address)try {url=webUrl(address)} catch { /* An embedded object needs no URL. */ }
  let kind:MediaKind|undefined=block.kind==='image' || block.kind==='video'?block.kind:undefined
  if (!kind && url) {
    if (/\.(mp4|webm|m4v|ogv)$/i.test(url.pathname)) kind='video'
    else if (/\.(png|jpe?g|webp|gif|avif)$/i.test(url.pathname)) kind='image'
    else if (isHostedVideo(url)
      || /(?:\bvideo\b|视频)/i.test(block.text.replace(/https?:\/\/\S+/gi,''))) kind='video-page'
  }
  if (!kind) return
  const title=block.text && !textUrl?block.text:kind==='image'?'原文图片':'原文视频'
  const clip=kind==='video'||kind==='video-page'
  return {blockId:block.id,title,kind,...(block.assetId && {assetId:block.assetId}),...(url && {url:url.href}),
    ...(clip && block.posterUrl && {posterUrl:block.posterUrl}),...(clip && block.posterAssetId && {posterAssetId:block.posterAssetId})}
}

export const mediaPlacementGap=(id:string)=>'原文素材 '+id+' 的对应步骤待核对。'
export const mediaRightsGap=(id:string)=>'原文素材 '+id+' 的车主展示授权待核对。'
const sectionStart=(b:Block)=>b.kind==='heading' || /^(?:(?:step|stage)\s+\d+\b|第[\d一二三四五六七八九十]+步|步骤\s*\d+|buying replacement parts|if the issue persists)/i.test(b.text)
export function sourceMediaCatalog(blocks:readonly Block[]) {
  return blocks.flatMap((block,index)=>{
    const item=sourceMediaItem(block)
    if(!item) return []
    const next=blocks[index+1]
    if (/^原文(?:视频|图片|插图)$/.test(item.title) && next?.kind==='paragraph' && !sectionStart(next) &&
        next.text.length<=220 && /(?:\bvideo\b|图示|图解|视频|👆)/i.test(next.text) && !next.text.startsWith('http')) item.title=next.text
    return [item]
  })
}

/** Bind immutable imported objects/links by their actual document positions. Never use a model-proposed URL. */
export function attachSourceMedia(graph:any,blocks:readonly Block[]) {
  const stepsByBlock=new Map<string,Set<any>>()
  const gaps=new Set<string>(graph.gaps || [])
  const media=new Map(sourceMediaCatalog(blocks).map(item=>[item.blockId,item]))
  for (const step of graph.steps) {
    const ids=Array.isArray(step.sourceBlockIds)?step.sourceBlockIds:[]
    for (const id of [...ids,step.evidence?.blockId]) {
      if (typeof id!=='string') continue
      let steps=stepsByBlock.get(id)
      if (!steps) stepsByBlock.set(id,steps=new Set())
      steps.add(step)
    }
  }
  let section=0
  for (const [i,block] of blocks.entries()) {
    if (sectionStart(block)) section=i
    const item=media.get(block.id)
    if (!item) continue
    let matches=stepsByBlock.get(block.id)
    // In Word, a drawing can split a single paragraph or table cell into several blocks.
    // Distinct table rows never inherit each other's media.
    const cell=block.word?.cell
    const inRow=(b:Block)=>cell?b.word?.cell?.table===cell.table && b.word.cell.row===cell.row:!b.word?.cell
    if (!matches && block.word) {
      const same=blocks.filter(b=>b.word?.paragraph===block.word!.paragraph && inRow(b))
      const candidates=new Set(same.flatMap(b=>[...(stepsByBlock.get(b.id) || [])]))
      if (candidates.size) matches=candidates
    }
    if (!matches) {
      for (let j=i-1;j>=section && inRow(blocks[j]);j--) {
        matches=stepsByBlock.get(blocks[j].id)
        if (matches) break
      }
    }
    if (matches?.size!==1) {gaps.add(mediaPlacementGap(item.blockId));continue}
    const [step]=matches
    const poster={...(item.posterAssetId && {posterAssetId:item.posterAssetId}),...(item.posterUrl && {posterUrl:item.posterUrl})}
    if (item.assetId) {
      const refs=step.media ??= []
      if (!refs.some((ref:any)=>ref.assetId===item.assetId || ref.sourceBlockId===item.blockId)) {
        refs.push({assetId:item.assetId,required:false,alt:item.title,kind:item.kind,sourceBlockId:item.blockId,...poster})
        gaps.add(mediaRightsGap(item.blockId))
      }
    } else if (item.url) {
      const links=step.supplements ??= []
      if (!links.some((ref:any)=>ref.url===item.url)) links.push({title:item.title,url:item.url,kind:item.kind,...poster})
    } else {
      const missing=step.unavailableSourceMedia ??= []
      if(!missing.includes(item.blockId)) missing.push(item.blockId)
      gaps.add('原文素材 '+item.blockId+' 无法读取，请补充相应图片或视频。')
    }
  }
  graph.gaps=[...gaps]
  return graph
}
