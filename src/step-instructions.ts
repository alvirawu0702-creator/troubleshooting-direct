import {bodyText,getBodyLayout,instructionSentences,readTextParts,type BodyPart} from '../admin/body-layout.js'
import type {Block} from './intake-parse.ts'
import {locateDocumentSteps} from './document-rules.ts'
import {attachSourceMedia,sourceMediaItem,mediaRightsGap} from './source-media.ts'
import {applySourceCompletions} from './source-completion.ts'

type Line={text:string;pos?:number;ordered?:boolean}
type Indexed={block:Block;pos:number}
const compact=(text:string)=>text.toLowerCase().replace(/[*_•]/gu,'').replace(/\s+/gu,' ').trim()
function terms(text:string) {
  const tokens=compact(text).match(/\p{Script=Han}+|[\p{L}\p{N}]+/gu)??[]
  return new Set(tokens.flatMap(t=>/^\p{Script=Han}/u.test(t)?Array.from(t.slice(1),(_,i)=>t.slice(i,i+2)):[t]).filter(t=>t.length>1))
}
function sourcePosition(text:string,source:Indexed[]) {
  const plain=compact(text)
  if(!plain)return
  const exact=source.filter(({block})=>compact(block.text).includes(plain))
  if(exact.length===1)return exact[0]
  if(exact.length>1)return
  const words=terms(text)
  if(words.size<4)return
  // Alignment affects presentation only. Ambiguous or weak matches may not bind a new asset.
  let best:Indexed|undefined,score=0,second=0
  for(const entry of source) {
    const original=terms(entry.block.text)
    let common=0
    for(const word of words)if(original.has(word))common++
    if(common<4)continue
    const ratio=common/(words.size+original.size-common)
    if(ratio>score){second=score;score=ratio;best=entry}
    else second=Math.max(second,ratio)
  }
  if(score>=.36 && score-second>=.1)return best
}
function sourceList(b?:Block) {
  if(!b)return
  if(b.word?.list)return b.word.list.ordered
  if(b.list)return b.list.ordered
  const [part]=readTextParts(b.text)
  return part?.type==='list'?part.ordered:undefined
}
function positionedLines(step:any,source:Indexed[],allowSourceLists:boolean):Line[] {
  const parts=readTextParts(step.body)
  const units=parts.flatMap<Line>(p=>p.type==='list'?p.items.map(text=>({text,ordered:p.ordered})):[{text:p.text}])
  const hints=Array.isArray(step.bodySourceIds) && step.bodySourceIds.length===units.length?step.bodySourceIds:[]
  const byId=new Map(source.map(e=>[e.block.id,e]))
  const lines:Line[]=[]
  for(const [i,unit] of units.entries()) {
    const hint=byId.get(hints[i])
    const sentences=parts.length===1 && unit.ordered===undefined && !hint?instructionSentences(unit.text):[unit.text]
    let group:Line|undefined
    for(const sentence of sentences) {
      const origin=hint??sourcePosition(sentence,source)
      const ordered=unit.ordered??(allowSourceLists?sourceList(origin?.block):undefined)
      if(group && group.pos===origin?.pos && group.ordered===ordered && (origin || group.text.length<100)) {
        group.text+=(/[。！？]$/u.test(group.text)?'':' ')+sentence
      } else {
        group={text:sentence,pos:origin?.pos,ordered}
        lines.push(group)
      }
    }
  }
  return lines
}
function indexSource(blocks:readonly Block[]) {
  const byId=new Map<string,Indexed>(),byAsset=new Map<string,number[]>(),byUrl=new Map<string,number[]>()
  const mediaIds=new Set<string>()
  blocks.forEach((block,pos)=>{
    byId.set(block.id,{block,pos})
    const item=sourceMediaItem(block)
    if(!item)return
    mediaIds.add(block.id)
    if(item.assetId){if(!byAsset.has(item.assetId))byAsset.set(item.assetId,[]);byAsset.get(item.assetId)!.push(pos)}
    if(item.url){if(!byUrl.has(item.url))byUrl.set(item.url,[]);byUrl.get(item.url)!.push(pos)}
  })
  return {byId,byAsset,byUrl,mediaIds}
}
function setLayout(step:any,index:ReturnType<typeof indexSource>,formatBody:boolean) {
  const all:Indexed[]=(Array.isArray(step.sourceBlockIds)?step.sourceBlockIds:[]).flatMap((k:string)=>index.byId.get(k)??[])
  const source=all.filter(({block})=>!index.mediaIds.has(block.id))
  function occurrence(positions:number[]|undefined) {
    if(!positions?.length)return -1
    if(positions.length===1)return positions[0]
    const exact=all.find(b=>positions.includes(b.pos))
    if(exact)return exact.pos
    if(!all.length)return -1
    return positions.reduce((best,p)=>Math.min(...all.map(b=>Math.abs(b.pos-p)))<Math.min(...all.map(b=>Math.abs(b.pos-best)))?p:best)
  }
  const entries=getBodyLayout({...step,bodyLayout:[]})
  const media=entries.filter(r=>r.type==='asset'||r.type==='link')
  const links=new Set(media.flatMap(r=>r.type==='link'?[r.url]:[]))
  const lines=positionedLines(step,source,formatBody).filter(l=>!links.has(l.text.match(/^\[[^\]\n]*\]\((https?:\/\/[^\s]+)\)$/i)?.[1]??l.text))
  const at=new Map<number,{part:BodyPart,pos:number}[]>()
  for(const item of media) {
    const asset=item.type==='asset'?step.media?.find((m:any)=>m.assetId===item.assetId):undefined
    const pos=item.type==='asset'
      ?(index.byId.get(asset?.sourceBlockId)?.pos??occurrence(index.byAsset.get(item.assetId)))
      :occurrence(index.byUrl.get(item.url))
    const after=pos<0?-1:lines.findIndex(l=>l.pos!==undefined && l.pos>pos)
    const appendAt=after<0?lines.length:after
    if(!at.has(appendAt))at.set(appendAt,[])
    at.get(appendAt)!.push({part:item,pos:pos<0?Infinity:pos})
  }
  const layout:BodyPart[]=[]
  for(let i=0;i<=lines.length;i++) {
    const adjacent=at.get(i)
    if(adjacent)layout.push(...adjacent.sort((a,b)=>a.pos-b.pos).map(entry=>entry.part))
    const line=lines[i]
    if(!line)continue
    if(line.ordered===undefined){layout.push({type:'paragraph',text:line.text});continue}
    const last=layout.at(-1)
    if(last?.type==='list' && last.ordered===line.ordered)last.items.push(line.text)
    else layout.push({type:'list',ordered:line.ordered,items:[line.text]})
  }
  step.bodyLayout=layout
  const formatted=bodyText(layout)
  if(formatBody && formatted && formatted!==bodyText(readTextParts(step.body)))step.body=formatted
  delete step.bodySourceIds
}

/** Run after immutable source provenance is checked. Never accept model-proposed media URLs. */
export function attachDocumentInstructions(graph:any,blocks:readonly Block[]) {
  attachSourceMedia(graph,blocks)
  const index=indexSource(blocks)
  for(const step of graph.steps) {
    if(Array.isArray(step.bodyLayout)){step.bodyLayout=getBodyLayout(step);continue}
    setLayout(step,index,true)
  }
  return graph
}

/** Present an older editor draft without changing its revision or overwriting authored text. */
export function hydrateLegacyInstructions(input:any,blocks:readonly Block[],immutableSuggestion?:any) {
  const graph=structuredClone(input)
  if(!Array.isArray(graph?.steps))return graph
  if(immutableSuggestion)applySourceCompletions(graph,blocks,immutableSuggestion)
  if(graph.steps.every((s:any)=>Array.isArray(s.bodyLayout))){
    for(const step of graph.steps)step.bodyLayout=getBodyLayout(step)
    return graph
  }
  const prior=new Map<string,any>((immutableSuggestion?.steps??[]).map((s:any)=>[s.id,s]))
  const archived={steps:graph.steps.map((s:any)=>{
    const base=prior.get(s.id)
    return {id:s.id,title:base?.title??s.title,evidence:base?.evidence??s.evidence,
      sourceBlockIds:s.sourceBlockIds??base?.sourceBlockIds}
  }),gaps:[] as string[]}
  locateDocumentSteps(archived,blocks)
  const sourceUrls=new Map<string,string[]>()
  for(const block of blocks) {
    const url=sourceMediaItem(block)?.url
    if(!url)continue
    if(!sourceUrls.has(url))sourceUrls.set(url,[])
    sourceUrls.get(url)!.push(block.id)
  }
  const claimed=new Set(archived.steps.flatMap((s:any)=>s.sourceBlockIds))
  for(const [i,origin] of archived.steps.entries()) {
    const body=graph.steps[i].body
    if(typeof body!=='string')continue
    for(const [url,ids] of sourceUrls) {
      if(ids.length===1 && !claimed.has(ids[0]) && body.includes(url))origin.sourceBlockIds.push(ids[0])
    }
  }
  attachSourceMedia(archived,blocks)
  const index=indexSource(blocks)
  const gaps=new Set<string>(graph.gaps??[])
  for(const [i,step] of graph.steps.entries()) {
    if(Array.isArray(step.bodyLayout)){step.bodyLayout=getBodyLayout(step);continue}
    const origin=archived.steps[i],base=prior.get(step.id)
    if(!Array.isArray(step.sourceBlockIds))step.sourceBlockIds=origin.sourceBlockIds
    // Explicit empty arrays and fields removed since generation preserve a prior edit.
    for(const field of ['supplements','media']) {
      if(origin[field] && !Object.hasOwn(step,field) && !Object.hasOwn(base??{},field)) {
        step[field]=origin[field]
        if(field==='media')for(const m of step.media)gaps.add(mediaRightsGap(m.sourceBlockId))
      }
    }
    const body=step.body
    setLayout(step,index,!!base && step.body===base.body)
    step.body=body
  }
  graph.gaps=[...gaps]
  return graph
}
