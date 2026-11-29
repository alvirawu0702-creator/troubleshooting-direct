import assert from 'node:assert/strict'
import test from 'node:test'
import {prepareVisualGraph} from '../src/glm-draft.ts'
import {hydrateLegacyInstructions} from '../src/step-instructions.ts'
import {generateLocalDraft} from '../src/local-generator.ts'
import {parseText} from '../src/intake-parse.ts'

const blocks=parseText('Step 1: Read the sample\nIf the calibration mark clears, no further checks are required.\nIf the warning remains, contact support.').blocks
const evidence=(i:number)=>({blockId:blocks[i].id,quote:blocks[i].text})
const raw=():any=>({title:'Chart check',description:'Read the chart.',applicability:'Sample',
  entry:'scan',gaps:[],steps:[{id:'scan',kind:'step',actor:'owner',scope:'general',title:'Read the sample',body:'Read the chart.',
    evidence:evidence(0),sourceBlockIds:blocks.map(b=>b.id),actions:[
      {id:'clear',type:'continue',label:'Calibration mark clears',target:'end',evidence:evidence(1)},
      {id:'service',type:'ticket',label:'Warning remains',evidence:evidence(2)}]},
  {id:'end',kind:'complete',actor:'owner',scope:'general',title:'Issue resolved',body:'The issue is resolved.',evidence:null,actions:[]}]})

test('GLM 正常完成凭进入条件溯源，保留服务分支，结束正文只陈述流程状态',()=>{
  const graph=prepareVisualGraph(raw(),'Chart',blocks)
  const end=graph.steps[1]
  assert.equal(end.kind,'complete')
  assert.equal(end.evidence.blockId,'b2')
  assert.deepEqual(end.actions,[])
  assert.equal(end.title,'Troubleshooting Complete')
  assert.doesNotMatch(end.body,/resolved|fixed/)
  assert.equal(graph.steps[0].actions[1].type,'ticket')
  assert.ok(!Object.hasOwn(end,'end'))
})

test('不能凭标题、文章末尾、引自其他步骤的原句或危险入边确定正常完成',()=>{
  const absent=raw()
  absent.steps[0].actions!.splice(0,1)
  assert.equal(prepareVisualGraph(absent,'x',blocks).steps[1].kind,'stop')
  const conflict=raw()
  conflict.steps[0].actions!.push({id:'unsafe',type:'continue',label:'Warning remains',target:'end',evidence:evidence(2)})
  const stopped=prepareVisualGraph(conflict,'x',blocks)
  assert.equal(stopped.steps[1].kind,'stop')
  assert.match(stopped.gaps.join(' '),/正常完成条件/)
  const other=[...blocks,{...blocks[1],id:'other'}]
  const off=raw()
  off.steps[0].actions![0].evidence={blockId:'other',quote:blocks[1].text}
  off.steps[0].title='Unnumbered observation'
  delete (off.steps[0] as any).evidence
  assert.equal(prepareVisualGraph(off,'x',other).steps[1].kind,'stop')
})

test('成功引文须对应按钮实际结果，包含颜色、否定、仅编号及有来源的同义选项',()=>{
  const material=parseText('Step 1: Read the light\nIf the light turns green, no further checks are required.\nIf the light turns red, contact support.').blocks
  const classify=(label:string,sets?:Record<string,string>,question?:string)=>{
    const graph=raw(),check=graph.steps[0]
    check.title='Read the light';check.question=question
    check.actions[0]={...check.actions[0],label,sets,evidence:{blockId:'b2',quote:material[1].text}}
    return prepareVisualGraph(graph,'chart',material).steps[1].kind
  }
  for(const label of ['Light','Red light','Light still not working','Light is not green','选项 2','2','No'])assert.equal(classify(label),'stop',label)
  assert.equal(classify('1. Green light'),'complete')
  assert.equal(classify('绿灯'),'complete')
  assert.equal(classify('选项 1',{greenLight:'confirmed'}),'complete')
  assert.equal(classify('选项 1',{greenLight:'denied'}),'stop')
  assert.equal(classify('Yes',undefined,'Is the light green?'),'complete')
  assert.equal(classify('No',{greenLight:'confirmed'},'Is the light green?'),'stop')
})

test('原已完成方向能随旧稿读取升级，保持界面已修改的按钮、正文和改回停止的人工选择',()=>{
  const original=raw();original.steps[1].kind='stop'
  const edited=structuredClone(original)
  Object.assign(edited.steps[1],{title:'My wrap-up',body:'Record the final reading.',customButtons:true,
    actions:[{type:'ticket',id:'optional',label:'Ask our team',url:'https://example.com/ask'}]})
  const next=hydrateLegacyInstructions(edited,blocks,original)
  assert.equal(next.steps[1].kind,'complete')
  assert.equal(next.steps[1].body,edited.steps[1].body)
  assert.deepEqual(next.steps[1].actions,edited.steps[1].actions)
  assert.equal(edited.steps[1].kind,'stop')
  next.steps[1].kind='stop'
  next.steps[1].actions=[]
  const reopened=hydrateLegacyInstructions(next,blocks,original)
  assert.equal(reopened.steps[1].kind,'stop')
  assert.deepEqual(reopened.steps[1].actions,[])
})

test('本地中文明确去向和英文带条件的结束语均生成中性终点，保留未成功时的工单',()=>{
  const cn=parseText('适用范围：工装\n步骤 1：观察标记\n是否看到绿色标记？\n绿色 → 排查结束；红色 → 提交工单').blocks
  for(const doc of [cn,blocks]){
    const graph=generateLocalDraft('检测',doc)
    const end=graph.steps.find(s=>s.kind==='complete')
    assert.ok(end)
    assert.deepEqual(end.actions,[])
    assert.ok(graph.steps.some(s=>s.actions.some(a=>a.type==='continue' && a.target===end.id)))
    assert.ok(!graph.steps.some(s=>s.kind==='resolved'))
  }
  assert.ok(generateLocalDraft('检测',cn).steps[0].actions.some(s=>s.type==='ticket'))
  const en=generateLocalDraft('检测',blocks)
  assert.ok(en.steps[0].actions.some(a=>en.steps.find(s=>s.id===a.target)?.kind==='stop'))
})
