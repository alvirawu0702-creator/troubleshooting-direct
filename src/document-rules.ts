import type {SourceBlock} from './graph.ts'
import {HttpError} from './errors.ts'
import {installDistinctGates} from './document-gate-duplicates.ts'
import {articleLocale,serviceCopy} from '../admin/service-links.js'
import {documentCopy} from './document-copy.ts'

type Block=SourceBlock & {kind?:string;word?:{paragraph?:number;headingLevel?:number;list?:unknown}}
type SourceGate={kind:'risk'|'safety'|'tools';start:number;end:number;positions?:number[];before?:string[]}
type Graph={steps:any[];entry:string;gaps:string[]}
const clean=(s:string)=>s.replace(/[*_#]/g,'').trim()
const numbered=/^(?:step\s+\d+\s*[:.)：、-]\s*|第\s*[一二三四五六七八九十\d]+\s*步\s*[:：、.-]?\s*|步骤\s*[一二三四五六七八九十\d]+\s*[:：、.-]?\s*)/i
const name=(s:string)=>clean(s).replace(numbered,'').replace(/\b(?:the|a|an)\b/gi,'').replace(/[\s:：.。-]+/g,'').toLowerCase()
const phase=/^(?:stage|phase)\s+\d+\b|^第.{1,5}阶段|^阶段\s*[一二三四五六七八九十\d]+/i
const shopping=/^(?:(?:buying|purchasing|how to (?:buy|purchase)) (?:replacement|spare) parts|购买(?:替换)?(?:配件|备件|零件)(?:说明|指南)?)[\s.。:：]*$/i
const serviceTitle=/^(?:if (?:the )?(?:issue|problem|fault) persists|(?:request|submit) (?:a )?(?:send-in repair|service ticket)|contact (?:customer )?support|(?:若|如果)?(?:问题|故障)(?:依然|仍然|仍)?(?:存在|持续|未解决)|联系售后|提交(?:售后)?工单)[\s.。:：]*$/i
const ticketText=/send[- ]in repair|(?:repair|service|support) (?:ticket|request)|request (?:a )?repair|提交.{0,6}工单|寄修/i
const unresolved=/\b(?:persists?|remains?|not resolved|unresolved|still (?:appears?|present))\b|仍(?:然)?(?:然|有|在|存在|显示|出现)|未(?:解决|消失|排除)|故障持续/i
const contact=/\b(?:contact|request|submit|send.in)\b.{0,48}\b(?:support|service|repair|ticket)\b|(?:联系|提交|申请).{0,12}(?:售后|客服|工单|寄修)/i
const purchaseText=/\b(?:buy(?:ing)?|purchas\w*|order(?:ing)?|spare supplies|obtain(?:ing)?|stockist|supplier|SKU)\b|购买|购件|采购|订购|选购|哪里取得|领用|领取|供应商/i
const endOfList=/^(?:what to do|what this means|instructions?|procedure|方法|操作[步骤说明]|检查步骤|判断结果)\b/i
const onlyProfessional=/\b(?:only (?:by |for )?(?:(?:an? |trained |authori[sz]ed |service )*(?:technician|professional))|(?:technicians?|professionals?) only|must (?:only )?be (?:done|performed) by|do not (?:attempt|perform) .{0,18}(?:yourself|at home))\b|仅(?:限|可由).{0,14}(?:专业|技师|维修人员)|禁止自行/i
const qualifiedChoice=/if you (?:choose|decide) to proceed.{0,120}(?:technical skills|qualified)|(?:如|若).{0,12}选择继续.{0,36}(?:技能|资质)/i
const powerOff=/powered off|power(?:ed)? (?:is )?off|disconnect (?:the )?power|断电|关闭.{0,6}电源|彻底关机/i

function gateKind(text:string):SourceGate['kind']|undefined {
  if (/^(?:tools (?:required|needed)|required (?:tools|equipment)|tools and (?:parts|materials)|equipment (?:and|&) materials|所需工具|工具清单|工具和配件|所需器材|准备工具)\s*(?:$|[:：])/i.test(text)) return 'tools'
  if (/^(?:(?:important )?safety warnings?|warning|caution|重要安全警告|安全警告|警告|安全提示|注意事项)\s*(?:$|[:：!！])/i.test(text)) return 'safety'
  if (/^(?:note|important|注意|提示|风险提示|保修提示)\s*[:：]/i.test(text) && /warranty|risk|danger|power|injur|hazard|skills|disconnect|风险|危险|质保|保修|安全|断电|受伤|技能/i.test(text)) return 'risk'
}
function boundaries(b:Block) {
  if(b.kind && !['paragraph','heading'].includes(b.kind))return false
  const t=clean(b.text)
  return numbered.test(t)||phase.test(t)||shopping.test(t)||serviceTitle.test(t)||!!gateKind(t)
}
function scan(blocks:readonly Block[]) {
  const gates:SourceGate[]=[],parts:number[]=[],support:number[]=[]
  for (let i=0;i<blocks.length;i++) {
    if(blocks[i].kind && !['paragraph','heading'].includes(blocks[i].kind!))continue
    const t=clean(blocks[i].text)
    if (shopping.test(t)) parts.push(i)
    if (serviceTitle.test(t)) support.push(i)
    const kind=gateKind(t)
    if (!kind) continue
    let end=i
    if (kind==='tools') {
      for (let j=i+1;j<blocks.length;j++) {
        const b=blocks[j],line=clean(b.text)
        if (boundaries(b)||b.kind==='heading'||endOfList.test(line)) break
        if (b.kind==='image'||b.kind==='video'||b.kind==='link') continue
        if (!line || (!b.word?.list && (line.length>200 || /[?？。！!]|(?:→|->)|\.\s*$/.test(line)))) break
        end=j
      }
    } else if (/[:：!！]\s*$/.test(t)||!t.match(/[:：!！]/)) {
      if (blocks[i+1] && !boundaries(blocks[i+1]) && blocks[i+1].kind!=='heading') end=i+1
    }
    gates.push({kind,start:i,end})
  }
  return {gates,parts,support}
}
export function documentIndex(blocks:readonly Block[]) {
  const {gates,parts,support}=scan(blocks)
  if (!gates.length && !parts.length && !support.length) return
  return {confirmations:gates.map(g=>({kind:g.kind,blocks:blocks.slice(g.start,g.end+1).map(b=>b.id)})),
    purchasingSections:parts.map(i=>blocks[i].id),serviceSections:support.map(i=>blocks[i].id)}
}
const ref=(b:Block)=>({blockId:b.id,quote:b.text.slice(0,220)})
function uniqueIds(graph:Graph) {
  const used=new Set(graph.steps.flatMap(s=>[s.id,...s.actions.map((a:any)=>a.id)]))
  return (prefix:string)=>{
    prefix=prefix.replace(/[^A-Za-z0-9._-]/g,'-').slice(0,80)
    let id=prefix,n=1
    while(used.has(id)) id=prefix+'-'+(++n)
    used.add(id)
    return id
  }
}
function note(graph:Graph,message:string) {if(!graph.gaps.includes(message)) graph.gaps.push(message)}
const gateBlocks=(g:SourceGate,blocks:readonly Block[])=>g.positions?g.positions.map(i=>blocks[i]):blocks.slice(g.start,g.end+1)

// The model handles paraphrases, languages and unnumbered sections. The program
// accepts references to this document and this graph only, and leaves disputed
// destinations in editorial review.
function readPlan(graph:Graph,raw:any,blocks:readonly Block[],index:ReturnType<typeof scan>,locations:Map<string,number>) {
  const nodes=new Map(graph.steps.map(s=>[s.id,s])),positions=new Map(blocks.map((b,i)=>[b.id,i]))
  const checked=(e:any)=>{const i=positions.get(e?.blockId);return i!==undefined && typeof e?.quote==='string' && e.quote.trim() && blocks[i].text.includes(e.quote)?i:undefined}
  const bad=(type:string)=>note(graph,'原文编排中有一项'+type+'的依据或步骤位置无法核实，请在草稿中核对。')
  if(!raw || typeof raw!=='object') {if(raw!=null)bad('章节');return new Set<string>()}
  const rows=(key:string)=>{if(raw[key]===undefined)return [];if(Array.isArray(raw[key]) && raw[key].length<=512)return raw[key];bad('章节');return []}
  for(const g of rows('gates')) {
    if(!g || !['risk','safety','tools'].includes(g.kind) || !Array.isArray(g.blockIds) || !g.blockIds.length ||
       !g.blockIds.every((v:any)=>positions.has(v)) || !Array.isArray(g.before) || !g.before.length ||
       !g.before.every((v:any)=>nodes.get(v)?.kind==='step') || (g.evidence && checked(g.evidence)===undefined)) {bad('前置判断');continue}
    const attested=[...new Set<number>(g.blockIds.map((v:string)=>positions.get(v)!))].sort((a,b)=>a-b)
    const existing=index.gates.find(h=>h.kind===g.kind && attested.includes(h.start))
    if(existing) {existing.before=g.before;existing.positions=attested;continue}
    index.gates.push({kind:g.kind,start:attested[0],end:attested.at(-1)!,positions:attested,before:g.before})
  }
  index.gates.sort((a,b)=>a.start-b.start)
  const removed=new Set<string>()
  for(const part of rows('purchasing')) {
    const i=checked(part?.evidence),s=nodes.get(part?.stepId)
    if(!s || i===undefined || !(s.sourceBlockIds.includes(blocks[i].id)||locations.get(s.id)===i)) {bad('购件说明');continue}
    if(!purchaseText.test(part.evidence.quote+' '+s.title) && s.actions.some((a:any)=>a.type==='continue')) {bad('购件说明');continue}
    if(s.sourceBlockIds.some((v:string)=>{
      const n=positions.get(v)
      return n!==undefined && numbered.test(clean(blocks[n].text)) && !shopping.test(clean(blocks[n].text).replace(numbered,''))
    }) || /(?:inspect|disconnect|measure|test|verify)\b|(?:检测|测量|断开连接|检查并)/i.test(s.title||'')) {bad('购件说明');continue}
    removed.add(s.id)
  }
  for(const route of rows('supportRoutes')) {
    const from=nodes.get(route?.from),to=nodes.get(route?.to),action=from?.actions.find((a:any)=>a.id===route.actionId)
    const c=checked(route?.condition),d=checked(route?.destination)
    if(!from || !to || from===to || !action || c===undefined || d===undefined || !to.actions.some((a:any)=>a.type==='ticket') ||
      !(from.sourceBlockIds.includes(blocks[c].id)||action.evidence?.blockId===blocks[c].id) ||
      !(to.sourceBlockIds.includes(blocks[d].id)||to.actions.some((a:any)=>a.evidence?.blockId===blocks[d].id)) ||
      /(?:go|proceed|continue) to (?:the )?(?:next |step|stage|check)|转到.{0,6}(?:步|检查)|继续(?:下一|检查)/i.test(route.condition.quote)) {bad('报修分支');continue}
    const actionSource=checked(action.evidence)
    if(actionSource!==undefined && actionSource!==c) {bad('报修分支');continue}
    const prior=nodes.get(action.target)
    if(prior && prior!==to && !removed.has(prior.id) && !shopping.test(clean(prior.title||''))) {
      // A plausible citation for a real destination does not authorize replacing
      // another functional check. Ambiguous conflicts require an editorial decision.
      bad('报修分支');continue
    }
    action.type='continue';action.target=to.id;action.evidence={blockId:blocks[c].id,quote:route.condition.quote}
  }
  return removed
}

// A source heading is a locator. It does not certify a paraphrased operation.
export function locateDocumentSteps(graph:Pick<Graph,'steps'>,blocks:readonly Block[]) {
  const byId=new Map(blocks.map((b,i)=>[b.id,i]))
  const titles=new Map<string,number[]>()
  blocks.forEach((b,i)=>{
    const n=name(b.text)
    if(n) titles.set(n,[...(titles.get(n)??[]),i])
  })
  const locations=new Map<string,number>()
  for (const s of graph.steps) {
    const cited=byId.get(s.evidence?.blockId)
    const ids:string[]=Array.isArray(s.sourceBlockIds)?[...new Set<string>(s.sourceBlockIds.filter((v:any)=>byId.has(v)))]:[]
    const matches=typeof s.title==='string'?titles.get(name(s.title)):undefined
    const index=matches?.length===1?matches[0]:cited??(ids.length?byId.get(ids[0]):undefined)
    s.sourceBlockIds=ids
    if(index!==undefined) {
      locations.set(s.id,index)
      if(!ids.includes(blocks[index].id)) ids.unshift(blocks[index].id)
      if(numbered.test(clean(blocks[index].text)) && matches?.length===1) {
        let j=index+1
        while(j<blocks.length && !boundaries(blocks[j]) && blocks[j].kind!=='heading') {
          if(!ids.includes(blocks[j].id)) ids.push(blocks[j].id)
          j++
        }
      }
    }
  }
  return locations
}

function repairService(graph:Graph,blocks:readonly Block[],locations:Map<string,number>,index:ReturnType<typeof scan>,id:ReturnType<typeof uniqueIds>,removed:Set<string>) {
  const copy=serviceCopy({...graph,language:articleLocale(graph,blocks)})
  const serviceSteps:{pos:number;step:any}[]=[]
  for (const pos of index.support) {
    let end=pos+1
    while(end<blocks.length && !boundaries(blocks[end]) && blocks[end].kind!=='heading') end++
    const source=blocks.slice(pos,end),ticket=source.find(b=>ticketText.test(b.text))
    if (!ticket) continue
    const found=graph.steps.filter(s=>{
      const anchor=locations.get(s.id)
      return anchor===pos || name(s.title || '')===name(blocks[pos].text) ||
        (anchor!==undefined && anchor>pos && anchor<end && s.actions.some((a:any)=>a.type==='ticket') &&
          !s.actions.some((a:any)=>a.target))
    })
    if(found.length>1){note(graph,'原文 '+blocks[pos].id+' 对应多个报修步骤，请核对工单入口。');continue}
    const step=found[0]??{id:id('support-'+blocks[pos].id),title:blocks[pos].text,actions:[]}
    if(!found.length) graph.steps.push(step)
    step.kind='step';step.actor='owner';step.scope='general'
    step.body=source.map((b,i)=>!i?b.text:
      (b.word?.paragraph && b.word.paragraph===source[i-1].word?.paragraph?' ':'\n\n')+b.text).join('')
    step.evidence=ref(blocks[pos]);step.sourceBlockIds=source.map(b=>b.id)
    const ticketButtons=step.actions.filter((a:any)=>a.type==='ticket')
    // Several differently worded service choices may refer to exactly one configured ticket URL.
    const exact=ticketButtons.find((a:any)=>name(a.label || '')===name(ticket.text))
    const primary=exact??ticketButtons[0]??{id:id('ticket-'+blocks[pos].id),label:copy.ticket,type:'ticket'}
    primary.evidence=ref(ticket)
    step.actions=[...step.actions.filter((a:any)=>a.type!=='ticket' || (a!==primary && (!!a.when ||
      (a.evidence?.blockId && a.evidence.blockId!==ticket.id)))),primary]
    locations.set(step.id,pos);serviceSteps.push({pos,step})
  }
  for(const s of graph.steps) {
    const start=locations.get(s.id)
    if(start===undefined || s.kind!=='step' || serviceSteps.some(v=>v.step===s)) continue
    let end=start+1
    while(end<blocks.length && !boundaries(blocks[end]) && blocks[end].kind!=='heading') end++
    const clauses=blocks.slice(start,end).filter(b=>unresolved.test(b.text) && contact.test(b.text))
    if(!clauses.length) continue
    const dest=serviceSteps.filter(v=>v.pos>=end)
    if(clauses.length!==1 || dest.length!==1) {
      if(serviceSteps.length) note(graph,'步骤 '+s.id+' 的未解决分支有多个可能的原文去向，请核对。')
      continue
    }
    const clause=clauses[0]
    const answers=s.actions.filter((a:any)=>unresolved.test(a.label || '') || a.evidence?.blockId===clause.id)
    if(answers.length>1) {note(graph,'步骤 '+s.id+' 有多个未解决按钮，请对照原文 '+clause.id+' 核对。');continue}
    const action=answers[0]??{id:id('persist-'+clause.id),label:documentCopy(articleLocale(graph,blocks)).persists}
    const prior=graph.steps.find(v=>v.id===action.target)
    if(prior && prior!==dest[0].step && prior.kind==='step' && !removed.has(prior.id) && !shopping.test(clean(prior.title||''))) {
      note(graph,'步骤 '+s.id+' 的原文报修条件和现有检查目标不一致，请核对原文 '+clause.id+'。')
      continue
    }
    if(!answers.length)s.actions.push(action)
    action.type='continue';action.target=dest[0].step.id;action.evidence=ref(clause)
  }
  for(const s of graph.steps)if(index.parts.includes(locations.get(s.id)??-1)||shopping.test(clean(s.title||'')))removed.add(s.id)
  if(!removed.size)return
  for(const s of graph.steps) for(const a of s.actions) if(removed.has(a.target)) {
    const stop=id('review-parts')
    graph.steps.push({id:stop,kind:'stop',actor:'owner',scope:'general',title:copy.stop,body:copy.stop,actions:[],evidence:a.evidence})
    note(graph,'步骤 '+s.id+' 的按钮「'+a.label+'」原先跳到购件说明，请核对实际检查去向。')
    a.target=stop
  }
  if(removed.has(graph.entry)) {
    const next=graph.steps.find(s=>!removed.has(s.id) && s.kind==='step')
    if(!next)throw new HttpError(422,'原文只识别出购件说明，未找到排障操作。')
    graph.entry=next.id;note(graph,'原入口属于购件说明，请核对新的流程入口。')
  }
  graph.steps=graph.steps.filter(s=>!removed.has(s.id))
}

function gateScope(g:SourceGate,blocks:readonly Block[],graph:Graph,locations:Map<string,number>) {
  // Stage-wide preambles apply to every entry into the stage. A notice inside a
  // numbered operation applies to that operation, including side entrances.
  let from=g.start,local=false
  for(let i=g.start-1;i>=0;i--) {
    const t=clean(blocks[i].text)
    if(phase.test(t) || shopping.test(t) || serviceTitle.test(t))break
    if(numbered.test(t)){from=i;local=true;break}
  }
  let to=g.end+1
  while(to<blocks.length) {
    const t=clean(blocks[to].text)
    if(phase.test(t)||shopping.test(t)||serviceTitle.test(t)||(local && numbered.test(t)))break
    to++
  }
  const ids=new Set<string>(g.before)
  if(g.positions)return ids
  for(const s of graph.steps) {
    const pos=locations.get(s.id)
    if(pos===undefined || pos<from || pos>=to || s.kind!=='step')continue
    if(gateKind(clean(blocks[pos].text)) || gateKind(clean(s.title || '')) || serviceTitle.test(clean(s.title || '')))continue
    ids.add(s.id)
  }
  return ids
}
function installGates(graph:Graph,blocks:readonly Block[],locations:Map<string,number>,gates:SourceGate[],id:ReturnType<typeof uniqueIds>,sharedPath:boolean) {
  const language=articleLocale(graph,blocks)
  const copy=documentCopy(language)
  const stopText=serviceCopy({...graph,language}).stop
  const usedFacts=new Set<string>()
  for(const s of graph.steps) {
    for(const map of [s.requires,s.stopWhen,s.end?.requires,...s.actions.flatMap((a:any)=>[a.sets,a.when])])
      if(map && typeof map==='object')for(const key of Object.keys(map))usedFacts.add(key)
  }
  const facts=new Map<SourceGate,string>()
  const operations=new Map(graph.steps.map(s=>[s.id,s]))
  const byStep=new Map<string,SourceGate[]>()
  for(const gate of gates) {
    const base=('gate-'+gate.kind+'-'+blocks[gate.start].id).replace(/[^A-Za-z0-9._-]/g,'-').slice(0,80)
    let fact=base,n=1
    while(usedFacts.has(fact))fact=base+'-'+(++n)
    usedFacts.add(fact);facts.set(gate,fact)
    const scope=gateScope(gate,blocks,graph,locations)
    if(!scope.size) {
      if(!graph.steps.some(s=>s.id===graph.entry))continue
      scope.add(graph.entry)
      note(graph,'原文 '+blocks[gate.start].id+' 的'+(gate.kind==='tools'?'工具清单':'风险提示')+' 已暂置在入口，请核对其适用范围。')
    }
    for(const key of scope)if(operations.has(key))byStep.set(key,[...(byStep.get(key)??[]),gate])
  }
  if(!byStep.size)return
  const grouped=new Map<string,any[]>(),chains=new Map<string,string>()
  const stopId=id('stop-before-check')
  let decline:any
  // Compute each boundary against the original edge, before adding any gates.
  // Overlapping scopes and side entrances should request exactly the new checks.
  function protect(from:string|null,dest:string) {
    let next=dest
    const prior=from?byStep.get(from):undefined
    const needed=(byStep.get(dest)??[]).filter(g=>!prior?.includes(g))
    for(const g of needed.reverse()) {
        const fact=facts.get(g)!
        const signature=JSON.stringify([fact,next])
        const existing=chains.get(signature)
        if(existing){next=existing;continue}
        if(graph.steps.length+chains.size+2>512)throw new HttpError(422,'加入来源中的必要判断后超过 512 个步骤，请按业务主题拆分。')
        const b=blocks[g.start],lines=gateBlocks(g,blocks).filter(x=>x.kind!=='image' && x.kind!=='video')
        const body=lines.map(x=>x.text).join('\n')
        const isPower=g.kind==='safety' && powerOff.test(body)
        const nodeId=id('check-'+b.id)
        const title=isPower?copy.power:copy[g.kind]
        const question=g.kind==='tools'?copy.ready:isPower?copy.off:copy.understood
        const evidence=ref(b)
        const node={id:nodeId,kind:'step',actor:'owner',scope:'general',title,question,body,evidence,
          sourceBlockIds:lines.map(x=>x.id),gateRole:g.kind,actions:[
            {id:id(nodeId+'-yes'),type:'continue',label:copy.yes,target:next,sets:{[fact]:'confirmed'},evidence},
            {id:id(nodeId+'-no'),type:'continue',label:copy.no,target:stopId,evidence}]}
        if(!decline)decline={id:stopId,kind:'stop',actor:'owner',scope:'general',title:stopText,
          body:stopText,evidence,actions:[]}
        chains.set(signature,nodeId)
        grouped.set(dest,[node,...(grouped.get(dest)??[])])
        next=nodeId
    }
    return next
  }
  graph.entry=protect(null,graph.entry)
  const legacyQualifiedPath=!sharedPath && !blocks.some(b=>onlyProfessional.test(b.text))
  for(const s of graph.steps) {
    for(const a of s.actions)if(a.target && byStep.has(a.target))a.target=protect(s.id,a.target)
    const required=byStep.get(s.id)
    if(!required)continue
    const permitsQualified=legacyQualifiedPath && required.some(g=>qualifiedChoice.test(gateBlocks(g,blocks).map(b=>b.text).join(' ')))
    const pos=locations.get(s.id)??-1
    if(permitsQualified && pos>=0 && numbered.test(clean(blocks[pos].text)) && s.actor==='professional') {
      s.actor='owner';s.scope='restricted'
      note(graph,'步骤 '+s.id+' 依原文允许在确认风险和技能条件后继续，请在送审前核对执行范围。')
    }
    s.requires={...s.requires,...Object.fromEntries(required.map(g=>[facts.get(g)!,'confirmed']))}
  }
  graph.steps=graph.steps.flatMap(s=>[...(grouped.get(s.id)??[]),s])
  if(decline)graph.steps.push(decline)
}

export function applyDocumentRules(graph:Graph,blocks:readonly Block[],plan?:unknown,sharedPath=true) {
  const index=scan(blocks),locations=locateDocumentSteps(graph,blocks),id=uniqueIds(graph)
  const removed=readPlan(graph,plan,blocks,index,locations)
  repairService(graph,blocks,locations,index,id,removed)
  installDistinctGates(graph,blocks,()=>installGates(graph,blocks,locations,index.gates,id,sharedPath))
  if(graph.steps.length>512)throw new HttpError(422,'加入来源中的必要判断后超过 512 个步骤，请按业务主题拆分。')
}
