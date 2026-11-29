import assert from 'node:assert/strict'
import test from 'node:test'
import {bodyText,getBodyLayout,readTextParts} from '../admin/body-layout.js'
import {hydrateLegacyInstructions,attachDocumentInstructions} from '../src/step-instructions.ts'
import {parseHtml,type Block} from '../src/intake-parse.ts'

const movie='https://manual.example/optics.mp4',secondMovie='https://manual.example/recheck.mp4'
const blocks:Block[]=[
  {id:'b1',kind:'heading',text:'Step 4: Prepare the chart'},
  {id:'b2',kind:'paragraph',text:'• Place the sample on the scale.'},
  {id:'b3',kind:'paragraph',text:'• Select the calibration mark.'},
  {id:'b4',kind:'link',text:'Watch the example',url:movie},
  {id:'b5',kind:'paragraph',text:'Read the result in the display.'},
  {id:'b6',kind:'heading',text:'Step 8: Recheck'},
  {id:'b7',kind:'link',text:'Second guide',url:secondMovie}
]
const sentence='Place the sample on the scale. Select the calibration mark. Read the result in the display.'
const base={steps:[{id:'left',title:'Prepare the chart',actor:'owner',body:sentence},
  {id:'right',title:'Recheck',body:'Read the result again.'}],gaps:[]}

test('旧稿打开可按原文在操作列表和下一段之间显示本步视频，保留手工标题和正文及基线',()=>{
  const draft=structuredClone(base)
  draft.steps[0].title='Revised chart title'
  const hydrated=hydrateLegacyInstructions(draft,blocks,base)
  assert.equal(hydrated.steps[0].body,sentence)
  assert.equal(hydrated.steps[0].title,'Revised chart title')
  assert.deepEqual(getBodyLayout(hydrated.steps[0]),[
    {type:'list',ordered:false,items:['Place the sample on the scale.','Select the calibration mark.']},
    {type:'link',url:movie},{type:'paragraph',text:'Read the result in the display.'}])
  assert.deepEqual(hydrated.steps[1].supplements.map((r:any)=>r.url),[secondMovie])
  assert.equal(Object.hasOwn(draft.steps[0],'supplements'),false)
  const updated=structuredClone(draft)
  updated.steps[0].body='Approved custom instructions. See chart.'
  const manual=hydrateLegacyInstructions(updated,blocks,base)
  assert.equal(manual.steps[0].body,updated.steps[0].body)
  assert.equal(bodyText(getBodyLayout(manual.steps[0])),updated.steps[0].body)
})

test('已移除、无权、跨步骤的媒体引用不可从布局中复原',()=>{
  const graph=hydrateLegacyInstructions(base,blocks,base)
  const step=graph.steps[0]
  step.supplements=[]
  step.bodyLayout.push({type:'asset',assetId:'private'},{type:'link',url:secondMovie})
  const hidden=hydrateLegacyInstructions(graph,blocks,base).steps[0]
  assert.ok(!getBodyLayout(hidden).some(m=>m.type==='link'||m.type==='asset'))
  const originalWithMedia=structuredClone(base)
  Object.assign(originalWithMedia.steps[0],{supplements:[{url:movie,title:'deleted'}]})
  assert.ok(!hydrateLegacyInstructions(base,blocks,originalWithMedia).steps[0].supplements)
  const explicit={...base,steps:base.steps.map(s=>({...s,supplements:[]}))}
  assert.deepEqual(hydrateLegacyInstructions(explicit,blocks,base).steps[0].supplements,[])
})

test('新稿支持翻译后的多段来源编号，图文穿插，忽略非本步伪造的段落编号',()=>{
  const graph:any={steps:[{id:'s',body:'先放样本。\n再看屏幕。',title:'量表',sourceBlockIds:['b1','b2','b3','b4','b5'],bodySourceIds:['b2','b5']}],gaps:[]}
  const src=attachDocumentInstructions(graph,blocks)
  assert.deepEqual(src.steps[0].bodyLayout.map((r:any)=>r.type),['list','link','paragraph'])
  assert.deepEqual(getBodyLayout(src.steps[0]).map(r=>r.type),['list','link','paragraph'])
  assert.ok(!Object.hasOwn(src.steps[0],'bodySourceIds'))
  assert.ok(!getBodyLayout(src.steps[0]).some(r=>r.type==='link' && r.url===secondMovie))
})

test('HTML 导入保留列表语义，相同视频在不同章节按各自原文位置放置',async()=>{
  const material=await parseHtml('<h2>Step 1: A</h2><ol><li>Open the tray.</li><li>Look at the mark.</li></ol>'+
    '<video src="'+movie+'"></video><h2>Step 2: B</h2><p>Check the window.</p><video src="'+movie+'"></video><p>Close the tray.</p>')
  const [h,a,b,video,h2,c,v2,d]=material.blocks
  assert.deepEqual([a.list?.ordered,b.list?.ordered],[true,true])
  const graph={steps:[
    {id:'s1',body:'Open the tray.\nLook at the mark.',sourceBlockIds:[h.id,a.id,b.id,video.id]},
    {id:'s2',body:'Check the window.\nClose the tray.',sourceBlockIds:[h2.id,c.id,v2.id,d.id]}],gaps:[]}
  const result=attachDocumentInstructions(graph,material.blocks)
  assert.deepEqual(getBodyLayout(result.steps[0]).map(r=>r.type),['list','link'])
  assert.deepEqual(getBodyLayout(result.steps[1]).map(r=>r.type),['paragraph','link','paragraph'])
})

test('小数与手工改写的语义空格不会被误当列表或被旧布局覆盖',()=>{
  assert.deepEqual(readTextParts('1.5 mm clearance.'),[{type:'paragraph',text:'1.5 mm clearance.'}])
  assert.equal(bodyText(getBodyLayout({body:'Disconnect.',bodyLayout:[{type:'paragraph',text:'Dis connect.'}]})),'Disconnect.')
})

test('同一段后连续媒体沿用原文的视频、图片顺序；白名单过滤旧字段',()=>{
  const material:Block[]=[blocks[0],blocks[1],blocks[3],{id:'img',kind:'image',text:'Original chart',assetId:'diagram'}]
  const graph={steps:[{id:'s',body:'Place the sample on the scale.',sourceBlockIds:material.map(b=>b.id)}]}
  const [step]=attachDocumentInstructions(graph,material).steps
  step.bodyLayout[0].internal='private'
  assert.deepEqual(getBodyLayout(step),[{type:'list',ordered:false,items:['Place the sample on the scale.']},
    {type:'link',url:movie},{type:'asset',assetId:'diagram'}])
})
