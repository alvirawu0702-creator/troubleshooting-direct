import assert from 'node:assert/strict'
import test from 'node:test'
import {applyDocumentRules} from '../src/document-rules.ts'
import {resolveStep} from '../src/graph.ts'

function sample() {
  const blocks=[{id:'b1',text:'Important Safety Warning: Make sure the vehicle is completely powered off.'},
    {id:'b2',text:'Step 1: Check the indicator'}]
  const ref=(i:number)=>({blockId:blocks[i].id,quote:blocks[i].text})
  const base={kind:'step',actor:'owner',scope:'general'}
  const graph:any={title:'Example',description:'Training',applicability:'Training',entry:'power',gaps:[],
    service:{ticket:'https://service.example/ticket',store:'https://service.example/store'},steps:[
    {...base,id:'power',title:'Power-off confirmation',question:'Is the vehicle completely powered off?',body:blocks[0].text,evidence:ref(0),
      actions:[{id:'yes',label:'Yes',type:'continue',target:'read',evidence:ref(0)},
        {id:'no',label:'No',type:'continue',target:'stop',evidence:ref(0)}]},
    {...base,id:'read',title:'Check the indicator',body:blocks[1].text,evidence:ref(1),actions:[{id:'finish',label:'Contact service',type:'ticket',evidence:ref(1)}]},
    {...base,id:'stop',kind:'stop',title:'Stop',body:blocks[0].text,evidence:ref(0),actions:[]}
  ]}
  return {blocks,graph}
}

test('相同来源和确认结果的简单模型判断仅保留一次，拒绝仍通往原停止步骤',()=>{
  const {graph,blocks}=sample()
  applyDocumentRules(graph,blocks)
  assert.deepEqual(graph.steps.map((s:any)=>s.id),['power','read','stop'])
  const fact=Object.keys(graph.steps[0].actions[0].sets)[0]
  assert.equal(graph.steps[1].requires[fact],'confirmed')
  assert.equal(resolveStep(graph,[{stepId:'power',actionId:'yes'}]).stepId,'read')
  assert.equal(resolveStep(graph,[{stepId:'power',actionId:'no'}]).kind,'stop')
})

test('普通操作引用警告段落且正文相同，仍保留操作与独立判断',()=>{
  const {graph,blocks}=sample()
  graph.steps[0].title='Inspect the power indicator'
  applyDocumentRules(graph,blocks)
  assert.equal(graph.steps[0].title,'Inspect the power indicator')
  const next=graph.steps.find((s:any)=>s.id===graph.steps[0].actions[0].target)
  assert.equal(next.gateRole,'safety')
  assert.equal(graph.steps[0].actions[0].sets,undefined)
})

test('沿原图连续出现的风险和工具确认不会再被询问一次',()=>{
  const {graph,blocks}=sample()
  blocks.splice(0,1,{id:'risk',text:'Note: Misalignment can void the warranty.'},
    {id:'tools',text:'Tools required'},{id:'items',text:'Calibration card'})
  const modelRisk=graph.steps[0],modelTools=structuredClone(modelRisk)
  Object.assign(modelRisk,{id:'risk-node',title:'Risk confirmation',body:blocks[0].text,
    question:'Do you understand this notice and meet all the conditions to proceed?',evidence:{blockId:'risk',quote:blocks[0].text}})
  Object.assign(modelTools,{id:'tools-node',title:'Tools required',body:'Tools required\nCalibration card',
    question:'Do you have all required tools?',evidence:{blockId:'tools',quote:blocks[1].text}})
  graph.entry=modelRisk.id
  modelRisk.actions[0].target=modelTools.id
  modelTools.actions[0].id='ready';modelTools.actions[1].id='unready'
  for(const step of [modelRisk,modelTools]) for(const a of step.actions)a.evidence=step.evidence
  graph.steps.splice(1,0,modelTools)
  applyDocumentRules(graph,blocks)
  assert.deepEqual(graph.steps.map((s:any)=>s.id),['risk-node','tools-node','read','stop'])
  const yes=[{stepId:modelRisk.id,actionId:'yes'}]
  assert.equal(resolveStep(graph,yes).stepId,modelTools.id)
  assert.equal(resolveStep(graph,[...yes,{stepId:modelTools.id,actionId:'unready'}]).kind,'stop')
  assert.equal(resolveStep(graph,[...yes,{stepId:modelTools.id,actionId:'ready'}]).stepId,'read')
})

test('原有写入、专业限定、反向问题或其他入口应保留双重判断并指明来源',()=>{
  for(const variant of ['sets','professional','inverse','other-path']){
    const {graph,blocks}=sample()
    if(variant==='sets')graph.steps[0].actions[0].sets={voltage:'confirmed'}
    if(variant==='professional')graph.steps[0].actor='professional'
    if(variant==='inverse')graph.steps[0].question='Is the power still on?'
    if(variant==='other-path') {
      graph.steps.unshift({id:'menu',kind:'step',actor:'owner',scope:'general',title:'Choose',body:'Choose',actions:[
        {id:'normal',label:'Normal',type:'continue',target:'power'},
        {id:'side',label:'Alternative',type:'continue',target:'read'}]})
      graph.entry='menu'
    }
    applyDocumentRules(graph,blocks)
    const generated=graph.steps.find((s:any)=>s.gateRole==='safety')
    assert.ok(generated && generated.id!=='power',variant)
    assert.ok(graph.gaps.some((g:string)=>g.includes('步骤 power') && g.includes('b1')),variant)
    assert.ok(graph.steps.find((s:any)=>s.id==='read').requires)
    if(variant==='other-path')assert.equal(resolveStep(graph,[{stepId:'menu',actionId:'side'}]).stepId,generated.id)
  }
})
