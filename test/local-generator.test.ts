import test from 'node:test';
import assert from 'node:assert/strict';
import { parseText, type Block } from '../src/intake-parse.ts';
import { generateLocalDraft } from '../src/local-generator.ts';
import { preflight, resolveStep } from '../src/graph.ts';

test('本地生成也将明确标注的安全条件和工具拆成独立判断',()=>{
  const blocks=parseText(['适用范围：扫描仪','安全提示：检查前须锁紧滑台。','所需工具：','黑白校色卡',
    '步骤 1：查看校验编号','是否看到编号？','是 → 提交工单','否 → 查找门店'].join('\n')).blocks;
  const graph=generateLocalDraft('编号',blocks);
  const safety=graph.steps.find(s=>s.id===graph.entry)!;
  const tools=graph.steps.find(s=>s.id===safety.actions[0].target)!;
  assert.match(safety.body,/锁紧滑台/);
  assert.match(tools.body,/黑白校色卡/);
  const next=graph.steps.find(s=>s.id===tools.actions[0].target)!;
  assert.equal(next.title,'查看校验编号');
  assert.deepEqual(next.actions.map(a=>a.type),['ticket','store']);
  assert.equal(resolveStep(graph,[{stepId:safety.id,actionId:safety.actions[1].id}]).kind,'stop');
});

test('本地生成按明确的步骤号和名称连接分支，并将每个按钮定位到原句',()=>{
  const blocks=parseText([
    '适用范围：测试车型 A','步骤 1：核对显示记录','仪表是否显示报警码？',
    '是 → 转到步骤 2；否 → 转售后','无法确认 → 转售后',
    '步骤 2：读取编号','能读出完整编号吗？','能读出 → 转到后续记录','无法确认 → 提交工单',
    '3. 后续记录','是否看到编号？','是 → 查找门店','否 → 联系售后',
  ].join('\n')).blocks;
  const graph=generateLocalDraft('编号检查',blocks);
  assert.equal(graph.steps.length,4);
  assert.equal(graph.title,'编号检查');
  assert.equal(graph.applicability,'测试车型 A');
  assert.deepEqual(graph.gaps,[]);
  assert.deepEqual(preflight(graph,blocks),[]);
  const start=resolveStep(graph,[]);
  assert.deepEqual(start.actions.map(a=>a.label),['是','否','无法确认']);
  assert.equal(resolveStep(graph,[{stepId:start.stepId,actionId:start.actions[0].id}]).title,'读取编号');
  assert.equal(resolveStep(graph,[{stepId:start.stepId,actionId:start.actions[2].id}]).kind,'stop');
  assert.deepEqual(graph.steps[0].actions[0].sets,{'answer-b2':'confirmed'});
  assert.deepEqual(graph.steps[0].actions[2].sets,{'answer-b2':'unknown'});
  for (const s of graph.steps) {
    for (const e of [s.evidence,...s.actions.map(a=>a.evidence!)]) {
      assert.ok(e && 'blockId' in e);
      assert.ok(blocks.find(b=>b.id===e.blockId)?.text.includes(e.quote));
    }
  }
});

test('本地生成保留通往专业步骤的分支、原文说明和工单按钮',()=>{
  const blocks=parseText(['适用范围：模拟样本','步骤 1：观察报警','请查看面板上的编号。','是否看到报警？','是 → 转到步骤 2',
    '步骤 2：维修技师检查内部模块','按厂家规程检查模块。','检查完成 → 提交工单'].join('\n')).blocks;
  const graph=generateLocalDraft('模块检查',blocks);
  const [observation,inspection]=graph.steps;
  assert.equal(observation.actor,'owner');
  assert.equal(observation.actions[0].target,inspection.id);
  assert.equal(inspection.actor,'professional');
  assert.equal(inspection.kind,'step');
  assert.equal(inspection.body,'按厂家规程检查模块。');
  assert.equal(inspection.actions[0].type,'ticket');
  assert.equal(inspection.requires,undefined);
  assert.deepEqual(graph.gaps,[]);
});

test('不同的原文产生不同草稿，未明示的前提、解决结论及操作间连接均交给编辑',()=>{
  const blocks=parseText('若车型已确认，专业人员检查后方可继续。\n如果显示恢复则转至已解决。').blocks;
  const graph=generateLocalDraft('车型说明',blocks);
  assert.equal(graph.steps.length,1);
  assert.ok(graph.steps.every(s=> s.actor==='professional' && !s.actions.length && s.kind!=='resolved'));
  assert.ok(graph.steps[0].body.includes(blocks[1].text));
  assert.ok(graph.gaps?.some(s=>s.includes('已解决')));
  assert.ok(graph.gaps?.some(s=>s.includes('适用范围')));
  assert.ok(preflight(graph,blocks).length);
  const different=generateLocalDraft('模拟复查',parseText('实测记录：灯色为绿色。').blocks);
  assert.match(different.steps[0].body,/绿色/);
  assert.notEqual(different.steps[0].title,graph.steps[0].title);
});

test('重复标题、未知目标及待授权素材均可定位，缺少文字会收到明确反馈',()=>{
  const blocks:Block[]=parseText('适用范围：样本\n1. 核对记录\n是否看到编号？\n是 → 转到记录\n否 → 已解决\n2. 记录\n3. 记录').blocks;
  blocks.push({id:'b9',kind:'image',text:'待复核图片',assetId:'private-original'});
  const graph=generateLocalDraft('检查',blocks);
  assert.ok(graph.gaps?.some(s=>s.includes('b4') && s.includes('记录')));
  assert.ok(graph.gaps?.some(s=>s.includes('b5') && s.includes('已解决')));
  assert.ok(!graph.steps[0].actions.length);
  assert.equal(graph.steps.at(-1)?.media?.[0]?.assetId,'private-original');
  assert.ok(!graph.steps.some(s=>s.kind==='resolved'));
  assert.throws(()=>generateLocalDraft('原文',[]),/文字段落/);
});

test('显式条件语句可按中文步骤号还原分支',()=>{
  const blocks=parseText('适用范围：示例\n第一步：查看编号\n能看到编号吗？\n若能看到编号，则转到第二步\n若无法确认，联系售后\n第二步：核对记录\n能读出完整编号吗？\n能 → 查找门店').blocks;
  const graph=generateLocalDraft('编号',blocks);
  assert.deepEqual(graph.gaps,[]);
  assert.equal(graph.steps[0].actions[0].target,graph.steps[1].id);
  assert.equal(graph.steps[0].actions[1].target,'stop-service');
});
