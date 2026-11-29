import type {SourceBlock} from './graph.ts'
import {locateDocumentSteps} from './document-rules.ts'
import {articleLocale,serviceCopy} from '../admin/service-links.js'
import {documentCopy} from './document-copy.ts'

const clean=(s:string)=>s.replace(/^[\s•*#-]+|[\s.!。！:：*]+$/gu,'').trim()
const terminalName=/^(?:(?:troubleshooting|diagnostics?|checks?|inspection|procedure|workflow)\s+(?:is\s+)?(?:complete[sd]?|finished|done)|(?:finish|end|complete)\s+(?:the\s+)?(?:troubleshooting|checks?|inspection|procedure)|(?:排障|排查|检查|排查流程|排障流程|检测)(?:已)?(?:完成|结束)|(?:完成|结束)(?:本次)?(?:排障|排查|检查|检测))$/iu
const repairClaim=/^(?:(?:(?:the|this)\s+)?(?:issue|problem|fault)\s+(?:(?:is|was|has been)\s+)?(?:resolved|fixed|cleared)|(?:问题|故障)(?:已经|现已|已)?(?:解决|修复|排除))$/iu
const explicitEnd=/(?:\b(?:no (?:further|additional|more) (?:checks?|steps?|action|troubleshooting) (?:is |are )?(?:required|needed|necessary)|(?:troubleshooting|checks?|inspection|procedure) (?:is |are )?(?:complete[d]?|finished)|(?:finish|end) (?:the |this )?(?:procedure|checks?|troubleshooting)|(?:the |this )?(?:issue|problem|fault) (?:has been |is )(?:resolved|fixed|cleared))\b)|无需(?:再|继续|进一步)(?:排查|排障|检查|操作)|(?:结束|完成)(?:本次|此项|本轮)?(?:排查|排障|检查)|(?:排查|排障|检查)(?:流程)?(?:已)?(?:结束|完成)|(?:问题|故障)(?:已|已经)(?:解决|排除|修复)/iu
const observable=/\b(?:disappears?|clears?|no longer (?:appears?|sounds?|shows?|occurs?)|(?:is |are )?gone|(?:back|returns?) to normal|works? (?:as expected|normally)|test passes)\b|(?:告警|警报|报警|提示|异响|故障码|异常|症状)(?:已|已经)?(?:消失|清除)|不再(?:出现|报警|显示)|恢复正常|(?:检测|测试)通过/iu
const diagnostic=/\b(?:was (?:caused by|faulty|defective)|(?:indicates?|confirms?) (?:that |the )|(?:is|was) the cause)\b|(?:原因为|原因是|说明|表明|可判断|即可判定)/iu
const hazardOrNext=/\b(?:persists?|remains?|still (?:present|appears?|on)|(?:not|never) (?:resolved|fixed|cleared)|(?:does(?:n't| not)|did(?:n't| not)) (?:disappear|clear|resolve)|unresolved|unsure|uncertain|cannot (?:verify|confirm)|contact|service ticket|repair request|mandatory|danger|unsafe|proceed|continue|repeat|recheck|go to|next step|must (?:check|verify))\b|仍(?:然)?(?:有|在|存在|出现|显示|报警)|未(?:修复|解决|排除|消失|通过)|尚未|无法确认|不确定|联系(?:客服|售后)|工单|门店|危险|下一步|转到|仍需|继续(?:检查|排查|排障)/iu
const conditional=/^(?:(?:if|when|once|after|provided that)\b|如果|若|当|如已|一旦)/iu
const safeText=(s:string)=>!hazardOrNext.test(s.replace(/无需(?:再|继续|进一步)(?:排查|排障|检查|操作)/gu,''))
export const completionDestination=(value:string)=>terminalName.test(clean(value)) || repairClaim.test(clean(value))

/** Keep each condition together with its consequence; a positive word in the other branch is insufficient. */
function clauses(text:string) {
  return text.split(/(?:[;；\n]|(?<=[。！？])|(?<=[.!?])\s+|(?<=\S)\s+(?=(?:if|when)\s)|[，,]\s*(?=(?:if\s|otherwise\b|若|如果|否则)))/iu).map(clean).filter(Boolean)
}
function closingClause(text:string,explicitOnly=false) {
  return safeText(text) && (explicitEnd.test(text) || (!explicitOnly && conditional.test(text) && observable.test(text) && diagnostic.test(text)))
}
export function sourceCompletionBranches(block:SourceBlock) {
  return clauses(block.text).filter(s=>conditional.test(s) && closingClause(s,true)).flatMap(original=>{
    const parts=original.split(/[，,]/u)
    return parts.length>1 ? [{original,label:parts[0].replace(/^(?:if|when)\s+|^(?:若|如果)/iu,'').trim(),block}] : []
  })
}

type Citation={blockId:string,quote:string}
// Normalize common observations, preserving negation, colours, identifiers, and values.
// Unknown paraphrases deliberately need editorial verification.
function observation(text:string) {
  return text.replace(/([a-z])([A-Z])/g,'$1 $2').toLowerCase()
    .replace(/^(?:选项|option)?\s*(?:\d+[.、)）:]|[a-z][.)])\s*/iu,'')
    .replace(/^(?:yes|no|是|否)[,，:：]\s*/iu,'')
    .replace(/\b(?:no longer (?:appears?|sounds?|shows?|occurs?)|disappears?|disappeared|clears?|cleared|gone)\b|不再(?:出现|显示|报警)|(?:已)?(?:消失|清除)/gu,' clear ')
    .replace(/\b(?:beeping|beeps?|warnings?|alarms?)\b|警报|告警|报警/gu,' alarm ')
    .replace(/绿(?:色)?/gu,' green ').replace(/红(?:色)?/gu,' red ').replace(/指示灯|灯光|灯/gu,' light ')
    .replace(/(?:若|如果|当)|\b(?:if|when|once|the|a|an|am|is|are|does|and|after|then|turns?|turned|i|see|can|you)\b/gu,' ')
    .replace(/[^\p{L}\p{N}]+/gu,' ').trim().replace(/\s+/gu,' ')
}
function corresponds(action:any,from:any,clause:string) {
  const condition=observation(clause.split(/[,，]|→|->|=>|⇒|\bthen\b/iu)[0])
  if(!condition)return false
  const words=new Set(condition.split(' '))
  const values=[...words].filter(w=>/^(?:clear|green|red|amber|blue|yellow|on|off|normal|pass(?:es)?|fail(?:s)?|above|below|\d+)$/u.test(w))
  const matches=(value:string)=>{
    const text=observation(value)
    if(!text || /^\d+$/u.test(text))return false
    if((/\bnot\b|\bnever\b|不|未|无/u.test(text))!==(/\bnot\b|\bnever\b|不|未|无/u.test(condition)))return false
    if(values.length && !values.some(v=>text.split(' ').includes(v)))return false
    if(/[\p{Script=Han}]/u.test(text) && condition.includes(text))return true
    return text.split(' ').every(w=>words.has(w))
  }
  const label=action.label.trim()
  if(matches(label))return true
  const neutralLabel=/^(?:yes|no|是|否|[a-z]|\d+|(?:option|result|choice)\s*[a-z\d]+|(?:分支|选项|答案|结果)\s*[a-z\d一二三四五六七八九十]+)[.、)）]?$/iu.test(label)
  if(!neutralLabel)return false
  if(typeof from.question==='string' && matches(from.question)) {
    if(/^(?:yes|是)$/iu.test(label))return true
    if(/^(?:no|否)$/iu.test(label))return false
  }
  return Object.entries({...action.when,...action.sets}).some(([fact,state])=>state==='confirmed' && matches(fact))
}
function sourceForBranch(action:any,from:any,ids:readonly string[],blocks:Map<string,SourceBlock>):Citation|undefined {
  if(typeof action.label!=='string' || !safeText(action.label))return
  const evidence=action.evidence
  if(evidence!=null && (typeof evidence.blockId!=='string' || typeof evidence.quote!=='string' || !evidence.quote.trim() ||
      !ids.includes(evidence.blockId) || !blocks.get(evidence.blockId)?.text.includes(evidence.quote)))return
  const found:Citation[]=[]
  for(const id of evidence?[evidence.blockId]:ids) {
    const block=blocks.get(id)
    if(!block)continue
    for(const text of clauses(block.text)) {
      if(!closingClause(text) || !corresponds(action,from,text))continue
      if(evidence) {
        const quote=clean(evidence.quote)
        if(!safeText(quote) || !(text.includes(quote) || quote.includes(text)))continue
      }
      found.push({blockId:id,quote:text})
    }
  }
  return found.length===1?found[0]:undefined
}

/** Upgrade only an attested normal leaf. Never use a title or an empty action list as evidence of success. */
export function applySourceCompletions(graph:any,source:readonly SourceBlock[],baseline?:any) {
  if(graph.completionRulesVersion===1 || !source.length || !Array.isArray(graph.steps))return graph
  const language=articleLocale(graph,source)
  const base=new Map<string,any>((baseline?.steps??[]).map((s:any)=>[s.id,s]))
  const blocks=new Map(source.map(b=>[b.id,b]))
  const origins=graph.steps.map((s:any)=>{
    const original=base.get(s.id)??s
    return {id:s.id,title:original.title,evidence:original.evidence,sourceBlockIds:s.sourceBlockIds?.length?s.sourceBlockIds:original.sourceBlockIds}
  })
  locateDocumentSteps({steps:origins},source)
  const refs=new Map<string,string[]>(origins.map((s:any)=>[s.id,s.sourceBlockIds]))
  const incoming=new Map<string,{action:any;from:any}[]>()
  for(const from of graph.steps)for(const action of from.actions??[]) {
    if(action.type!=='continue' || !action.target)continue
    if(!incoming.has(action.target))incoming.set(action.target,[])
    incoming.get(action.target)!.push({action,from})
  }
  for(const s of graph.steps) {
    const original=baseline?base.get(s.id):s
    if(!original || (baseline && original.kind!==s.kind) || !['stop','complete'].includes(s.kind))continue
    const proposed=s.kind==='complete'
    const text=String(original.body??'')
    const generatedLeaf=completionDestination(original.title??'') || completionDestination(text) || (safeText(text) && (explicitEnd.test(text) || diagnostic.test(text)))
    if(!proposed && (!generatedLeaf || original.actions?.length || !safeText(original.title??'') || !safeText(text)))continue
    const links=incoming.get(s.id)??[]
    if(baseline && links.some(({from,action})=>!base.get(from.id)?.actions?.some((a:any)=>a.id===action.id && a.type==='continue' && a.target===s.id)))continue
    if(baseline && ((s.title!==original.title && !safeText(s.title??'')) || (s.body!==original.body && !safeText(s.body??''))))continue
    const evidence=links.map(({action,from})=>sourceForBranch(action,from,refs.get(from.id)??[],blocks))
    if(s.gateRole || s.stopWhen || s.safety || !links.length || evidence.some(e=>!e)) {
      if(proposed) {
        s.kind='stop'
        s.title=serviceCopy({...graph,language}).stop;s.body=s.title
        s.actions=[]
        const message='步骤 '+s.id+' 的正常完成条件缺少逐条可核对的原文依据。'
        if(!graph.gaps.includes(message))graph.gaps.push(message)
      }
      continue
    }
    s.kind='complete'
    const copy=documentCopy(language)
    if(s.title===original.title && (repairClaim.test(clean(s.title??'')) || (proposed && !baseline)))s.title=copy.complete
    if(s.body===original.body && (repairClaim.test(clean(s.body??'')) || (proposed && !baseline)))s.body=copy.completed
    if(!s.evidence && !original.evidence)s.evidence=evidence[0]
    const reminder='步骤 '+s.id+' 的依据待核对'
    if(s.evidence && baseline?.gaps?.includes(reminder))graph.gaps=graph.gaps.filter((m:string)=>m!==reminder)
  }
  graph.completionRulesVersion=1
  return graph
}
