import assert from 'node:assert/strict';
import test from 'node:test';
import {defaultServiceLinks as service} from '../src/service-defaults.ts';
import {prepareVisualGraph} from '../src/glm-draft.ts';
import {preflight,resolveStep,type Answer,type FlowGraph} from '../src/graph.ts';

const manuals=[
  {
    name:'灯片扫描仪',menu:'从粗扫或直接从精扫开始。',risk:'自行移动标尺会丢失校准。不能接受重新校准时应交给服务人员。',
    safety:'调整位置前，请先锁住滑台。',tools:'请先把下面两件物品放在桌面上。',items:'灰卡、标尺夹',
    early:'甲段 · 对照灰卡校色。',middle:'偏色仍在时，继续执行精扫检查。',later:'末段 · 精扫检查',
    unresolved:'精扫检查后仍有偏色，请到协助台提交支持单。',parts:'耗材从哪里取得',desk:'协助台 · 在这里提交支持单。'
  },
  {
    name:'Microfilm viewer',menu:'Begin at the reel or go directly to the focus check.',
    risk:'Moving a lens carrier can invalidate its alignment certificate. Contact the service desk if this is unacceptable.',
    safety:'Secure the film carriage before opening the viewing tray.',tools:'Have the following items at hand.',
    items:'A numbered sleeve and a calibration card',early:'C · Reel alignment',middle:'If the blur is still visible, continue to Focus check.',
    later:'J · Focus check',unresolved:'If the blur persists after the focus check, open a service request at the assistance desk.',
    parts:'Where to obtain spare supplies',desk:'Assistance desk · Open a service request here.'
  }
];
type Manual=typeof manuals[number];
function fixture(doc:Manual) {
  const blocks=Object.entries(doc).filter(([key])=>key!=='name').map(([id,text])=>({id,text}));
  const evidence=(id:keyof Manual)=>({blockId:id,quote:doc[id]});
  const route=(id:string,ref:keyof Manual,target:string)=>({id,label:doc[ref],type:'continue',target,evidence:evidence(ref)});
  const step=(id:string,ref:keyof Manual,actions:object[])=>({id,kind:'step',actor:'owner',scope:'general',
    title:doc[ref],body:doc[ref],evidence:evidence(ref),actions});
  const sourcePlan={
    gates:[
      {kind:'risk',blockIds:['risk'],before:['reel','focus']},
      {kind:'safety',blockIds:['safety'],before:['reel','focus']},
      {kind:'tools',blockIds:['tools','items'],before:['reel','focus']}
    ],
    purchasing:[{stepId:'supplies',evidence:evidence('parts')}],
    supportRoutes:[{from:'focus',actionId:'still-late',to:'service',condition:evidence('unresolved'),destination:evidence('desk')}]
  };
  const graph={title:doc.name,description:doc.menu,applicability:doc.name,entry:'start',gaps:[],sourcePlan,steps:[
    step('start','menu',[route('main','early','reel'),route('shortcut','later','focus')]),
    step('reel','early',[route('still-early','middle','focus')]),
    step('focus','later',[route('still-late','unresolved','supplies')]),
    step('supplies','parts',[route('after-catalog','desk','service')]),
    step('service','desk',[{id:'open-case',label:doc.desk,type:'ticket',evidence:evidence('desk')}])
  ]};
  return {graph,blocks,evidence};
}
function passGates(g:FlowGraph,answers:Answer[],destination:string,manual:Manual) {
  const passed:string[]=[];
  let page=resolveStep(g,answers);
  while(page.stepId!==destination) {
    assert.ok(passed.length<3,'抵达操作步骤的路径不能重复要求同一个前提');
    const node=g.steps.find(s=>s.id===page.stepId)!;
    assert.equal(page.kind,'step');
    const role=(['risk','safety','tools'] as const).find(key=>page.body.includes(manual[key]));
    assert.ok(role,'每个判断都应独立展示对应的原文提示');
    if(role==='tools') assert.ok(page.body.includes(manual.items),'工具名称应和提醒一起呈现');
    const yes=node.actions.find(a=>a.type==='continue' && Object.values(a.sets??{}).includes('confirmed'));
    assert.ok(yes);
    const no=node.actions.find(a=>a.id!==yes.id);
    assert.ok(no);
    const declined=resolveStep(g,[...answers,{stepId:page.stepId,actionId:no.id}]);
    assert.ok(['stop','store','ticket'].includes(declined.kind),'未满足条件不得进入后续技术操作');
    passed.push(role);
    answers=[...answers,{stepId:page.stepId,actionId:yes.id}];
    page=resolveStep(g,answers);
  }
  assert.deepEqual([...passed].sort(),['risk','safety','tools']);
  return answers;
}

for(const doc of manuals) test(doc.name+'按引文编排提示、器材和联系服务分支，所有侧面入口都执行确认',()=>{
  const {graph,blocks}=fixture(doc);
  const g:FlowGraph={...prepareVisualGraph(graph,doc.name,blocks,true),service};
  assert.ok(!g.steps.some(step=>step.id==='supplies'),'来源中的单独采购章节不应作为检查步骤');
  assert.deepEqual(preflight(g,blocks).filter(i=>i.code!=='gap'),[]);
  const main=passGates(g,[{stepId:'start',actionId:'main'}],'reel',doc);
  const focus=resolveStep(g,[...main,{stepId:'reel',actionId:'still-early'}]);
  assert.equal(focus.stepId,'focus','中途异常应继续原文指定的下一项检查');
  const side=passGates(g,[{stepId:'start',actionId:'shortcut'}],'focus',doc);
  const toDesk=[...side,{stepId:'focus',actionId:'still-late'}];
  assert.equal(resolveStep(g,toDesk).stepId,'service');
  assert.equal(resolveStep(g,[...toDesk,{stepId:'service',actionId:'open-case'}]).url,service.ticket);
});

test('原文中存在的句子也不能替另一条答案证明应直接报修',()=>{
  const doc=manuals[1],{graph,blocks,evidence}=fixture(doc);
  const mistaken={from:'reel',actionId:'still-early',to:'service',condition:evidence('unresolved'),destination:evidence('desk')};
  graph.sourcePlan.supportRoutes.unshift(mistaken);
  const g=prepareVisualGraph(graph,doc.name,blocks,true);
  assert.equal(g.steps.find((s:{id:string})=>s.id==='reel').actions[0].target,'focus');
  assert.ok(g.gaps.length,'跨步引用造成的冲突应提示编辑者');
});

for (const doc of manuals) test(doc.name+'中途原句明确要求下一项检查时，模型提议的工单目标须待核对',()=>{
  const {graph,blocks,evidence}=fixture(doc);
  graph.sourcePlan.supportRoutes.unshift({from:'reel',actionId:'still-early',to:'service',
    condition:evidence('middle'),destination:evidence('desk')});
  const out=prepareVisualGraph(graph,doc.name,blocks,true);
  assert.equal(out.steps.find((s:{id:string})=>s.id==='reel').actions[0].target,'focus');
  assert.ok(out.gaps.length);
});

test('虚构引文与不存在的块不能移除已知步骤或插入无来源的确认',()=>{
  const doc=manuals[0],{graph,blocks}=fixture(doc);
  graph.sourcePlan.purchasing=[{stepId:'reel',evidence:{blockId:'early',quote:'这里出售商品'}}];
  graph.sourcePlan.gates=[{kind:'tools',blockIds:['absent-block'],before:['focus']}];
  graph.sourcePlan.supportRoutes=[];
  const out=prepareVisualGraph(graph,doc.name,blocks,true);
  assert.ok(out.steps.some((s:{id:string})=>s.id==='reel'));
  assert.ok(!out.steps.some((s:{evidence?:{blockId:string}})=>s.evidence?.blockId==='absent-block'));
  assert.ok(out.gaps.length,'无效编排依据应显式列为待核对');
});

test('跨步骤的安全要求和只适用于下一步的工具清单发生重叠时，各入口只确认新进入的条件',()=>{
  const doc=manuals[0],{graph,blocks}=fixture(doc);
  graph.sourcePlan.gates[0].before=['focus'];
  graph.sourcePlan.gates[2].before=['focus'];
  const g={...prepareVisualGraph(graph,doc.name,blocks,true),service};
  function visit(answers:Answer[],destination:string) {
    const roles:string[]=[];
    let page=resolveStep(g,answers);
    while(page.stepId!==destination) {
      assert.ok(roles.length<3);
      const step=g.steps.find((s:{id:string})=>s.id===page.stepId);
      assert.ok(step.gateRole);
      roles.push(step.gateRole);
      const yes=step.actions.find((a:{sets?:object})=>a.sets);
      answers=[...answers,{stepId:step.id,actionId:yes.id}];
      page=resolveStep(g,answers);
    }
    return {roles,answers};
  }
  const first=visit([{stepId:'start',actionId:'main'}],'reel');
  assert.deepEqual(first.roles,['safety']);
  const later=visit([...first.answers,{stepId:'reel',actionId:'still-early'}],'focus');
  assert.deepEqual(later.roles,['risk','tools']);
  assert.deepEqual(visit([{stepId:'start',actionId:'shortcut'}],'focus').roles,['risk','safety','tools']);
});
