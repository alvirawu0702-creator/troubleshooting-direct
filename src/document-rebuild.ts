import {prepareVisualGraph} from './glm-draft.ts'
import {preflight,type SourceBlock} from './graph.ts'
import type {Block} from './intake-parse.ts'
import {attachDocumentInstructions} from './step-instructions.ts'
import {applySourceCompletions} from './source-completion.ts'
import {draftPathWarnings,isDraftPathIssue} from './draft-paths.ts'
import {expect,HttpError} from './errors.ts'

export function checkGeneratedGraph(graph:any,corpora:readonly (readonly SourceBlock[])[],full:boolean,editable:boolean) {
  const check={...graph,gaps:[],service:{ticket:'https://service.invalid/ticket',store:'https://service.invalid/store'}}
  if(full)graph.pathWarnings=[]
  for(const [i,corpus] of corpora.entries()) {
    const findings=preflight(check,corpus)
    if(full && i===0) {
      graph.pathWarnings=draftPathWarnings(check,findings)
      for(const w of graph.pathWarnings)if(!graph.gaps.includes(w.message))graph.gaps.push(w.message)
    }
    for(const f of findings) {
      if(full && (f.code==='evidence'||isDraftPathIssue(f)))continue
      if(editable && ['orphan','cycle'].includes(f.code)) {
        const message=(f.stepId?'步骤 '+f.stepId+' · ':'')+f.message
        if(!graph.gaps.includes(message))graph.gaps.push(message)
      } else throw new HttpError(422,'模型草稿未通过校验。'+f.message)
    }
  }
  delete graph.service
}

// Takes a stored, authenticated generation, never the editor's working copy.
export function rebuildDocumentDraft(snapshot:any,title:string,blocks:readonly Block[],archiveIsCurrent=false) {
  expect(Array.isArray(snapshot?.steps) && snapshot.steps.length && Array.isArray(snapshot.gaps),422,'历史生成底稿缺少可读取的步骤。')
  const archived=structuredClone(snapshot)
  for(const step of archived.steps) {
    delete step.customButtons
    for(const action of step.actions ?? []) {
      delete action.url
      delete action.sku
    }
  }
  const oldPaths=new Set((archived.pathWarnings??[]).map((w:any)=>w.message))
  const priorFindings=preflight({...archived,gaps:[],service:{ticket:'https://service.invalid/ticket',store:'https://service.invalid/store'}},blocks)
  for(const f of priorFindings)if(['orphan','cycle'].includes(f.code))oldPaths.add((f.stepId?'步骤 '+f.stepId+' · ':'')+f.message)
  archived.gaps=archived.gaps.filter((m:string)=>!oldPaths.has(m))
  const graph=archiveIsCurrent?archived:prepareVisualGraph(archived,title,blocks)
  if(archiveIsCurrent)applySourceCompletions(graph,blocks)
  // Earlier templates stored these generated evidence reminders separately from
  // the null evidence itself. Remove reminders only for removed or repaired fields.
  const nodes=new Map<string,any>(graph.steps.map((s:any)=>[s.id,s]))
  graph.gaps=graph.gaps.filter((m:string)=>{
    const match=/^步骤 ([\w.-]+)(?: 按钮 ([\w.-]+))? 的依据待核对$/.exec(m)
    if(!match)return true
    const s=nodes.get(match[1]),item=match[2]?s?.actions.find((a:any)=>a.id===match[2]):s
    return item && item.evidence===null
  })
  attachDocumentInstructions(graph,blocks)
  checkGeneratedGraph(graph,[blocks],true,true)
  return graph
}
