import type {SourceBlock} from './graph.ts'

type Graph={steps:any[];entry:string;gaps:string[]}
type Role='risk'|'safety'|'tools'
const normalize=(s:unknown)=>typeof s==='string'?s.replace(/[*#]/g,'').replace(/\s+/gu,' ').trim().toLowerCase():''
const titles:Record<Role,RegExp>={
  risk:/^(?:风险(?:提示|确认|与操作条件确认)|保修(?:风险)?(?:提示|确认)|risk (?:and prerequisites|confirmation|acknowledg(?:e)?ment)|warranty (?:risk|warning))$/i,
  safety:/^(?:断电确认|安全(?:警告|条件确认|确认)|重要安全警告|(?:important )?safety (?:warning|confirmation|check)|power[- ]off (?:check|confirmation))$/i,
  tools:/^(?:工具(?:与配件|和配件)?(?:确认|清单)|所需工具|(?:required tools|tools required)|tools? (?:readiness|check|confirmation)|tools and parts check)$/i
}
const yes=/^(?:yes|confirmed(?:, continue)?|ready|是|已确认(?:，继续)?|已备齐|已断电)$/i
const no=/^(?:no|not ready(?:, stop here)?|stop|否|未确认|未备齐|未断电|未满足，停止检查)$/i
const hasEntries=(value:any)=>value!=null && (typeof value!=='object'||Object.keys(value).length>0)

// The model gate must have a single affirmative route and a real service or stop
// on refusal. Original decision buttons and the original refusal destination are retained.
function affirmative(s:any,nodes:Map<string,any>) {
  if(s.actions.length!==2)return
  const positive=s.actions.find((a:any)=>a.type==='continue' && yes.test(normalize(a.label)))
  const negative=s.actions.find((a:any)=>no.test(normalize(a.label)) &&
    (a.type==='ticket'||a.type==='store'||(a.type==='continue' && nodes.get(a.target)?.kind==='stop')))
  if(positive && negative && nodes.has(positive.target))return positive
}
function sameQuestion(s:any,canonical:any) {
  const q=normalize(s.question).replace(/[?？]$/,'')
  if(!q)return false
  if(q===normalize(canonical.question).replace(/[?？]$/,''))return true
  if(canonical.gateRole==='tools')return /^(?:do you have all (?:the |the required )?(?:listed |required )?tools(?: and parts)?|是否已备齐(?:上述|所需|全部)?工具(?:和配件)?)$/.test(q)
  if(canonical.gateRole==='safety' && /power[- ]off|断电/i.test(canonical.title))
    return /^(?:is the (?:vehicle|scooter) (?:completely )?powered off|车辆(?:是否)?已(?:完全|彻底)?断电|是否已(?:完全|彻底)?断电)$/.test(q)
  return false
}

// Is the new gate still reachable without selecting this exact affirmative action?
// Include all structural edges, even those with guards, to keep side entrances safe.
function canBypass(graph:Graph,nodes:Map<string,any>,answer:any,gate:string) {
  const todo=[graph.entry],seen=new Set<string>()
  while(todo.length){
    const current=todo.pop()!
    if(current===gate)return true
    if(seen.has(current))continue
    seen.add(current)
    for(const a of nodes.get(current)?.actions??[])if(a!==answer && a.target)todo.push(a.target)
  }
  return false
}

export function installDistinctGates(graph:Graph,blocks:readonly SourceBlock[],install:()=>void) {
  const original=new Set(graph.steps)
  install()
  const added=graph.steps.filter(s=>!original.has(s))
  const gates=added.filter(s=>s.gateRole)
  if(!gates.length)return
  const nodes=new Map<string,any>(graph.steps.map(s=>[s.id,s]))
  const source=new Map(blocks.map(b=>[b.id,b.text]))
  for(const s of original) {
    if(s.kind!=='step')continue
    const ids=new Set([s.evidence?.blockId,...(s.sourceBlockIds??[])])
    const matches=gates.filter(g=>g.sourceBlockIds.some((id:string)=>ids.has(id)) &&
      (titles[g.gateRole as Role].test(normalize(s.title)) || sameQuestion(s,g) || s.gateRole===g.gateRole))
    if(!matches.length)continue
    const a=affirmative(s,nodes)
    // Identify the corresponding generated check after the model's affirmative choice.
    // A functional operation, an ambiguous decision or a loop terminates the search.
    let next=a?.target
    const visited=new Set<string>()
    let found:any
    while(next && !visited.has(next)) {
      visited.add(next)
      const step=nodes.get(next)
      if(matches.includes(step)){found=step;break}
      if(!step || !Object.values(titles).some(t=>t.test(normalize(step.title))))break
      next=affirmative(step,nodes)?.target
    }
    const quote=s.evidence?.quote
    if(!found || !a || !titles[found.gateRole as Role].test(normalize(s.title)) ||
      s.actor!=='owner'||s.scope!=='general'||[s.requires,s.stopWhen,s.end,s.media,s.supplements,s.safety].some(hasEntries) ||
      s.actions.some((item:any)=>hasEntries(item.sets)||hasEntries(item.when)) ||
      !found.sourceBlockIds.includes(s.evidence?.blockId) || typeof quote!=='string' || !quote.trim() || !source.get(s.evidence.blockId)?.includes(quote) ||
      ![...ids].every(id=>found.sourceBlockIds.includes(id)) || normalize(s.body)!==normalize(found.body) || !sameQuestion(s,found) ||
      canBypass(graph,nodes,a,found.id)) {
      const message='步骤 '+s.id+'「'+s.title+'」可能重复确认原文 '+matches[0].sourceBlockIds.join('、')+' 的前提，请核对两个判断的分支和适用范围。'
      if(!graph.gaps.includes(message))graph.gaps.push(message)
      continue
    }
    // Take the source-backed question and the generated fact write together. All
    // paths into the removed copy have passed this precise answer, never a refusal.
    const pass=found.actions[0]
    s.question=found.question;s.gateRole=found.gateRole;s.sourceBlockIds=found.sourceBlockIds
    a.sets={...pass.sets}
    for(const step of nodes.values())for(const edge of step.actions)if(edge.target===found.id)edge.target=pass.target
    nodes.delete(found.id)
  }
  const targets=new Set([graph.entry,...[...nodes.values()].flatMap(s=>s.actions.map((a:any)=>a.target))])
  graph.steps=graph.steps.filter(s=>nodes.has(s.id) && (original.has(s)||s.kind!=='stop'||targets.has(s.id)))
}
