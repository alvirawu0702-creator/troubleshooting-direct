import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { preflight, publicSummary, resolveStep, resolveStepWithMedia, engineerView, PathError } from "../src/graph.ts";
import type { Answer, FlowGraph, Step } from "../src/graph.ts";
import {articleLocale,articleServiceText,professionalRiskNotice,serviceCopy,serviceHref,serviceState} from '../admin/service-links.js';

function sample(): FlowGraph {
  return JSON.parse(readFileSync(new URL("../samples/alarm-14.json", import.meta.url), "utf8"));
}
function get(g: FlowGraph, id: string) { return g.steps.find(s => s.id === id)!; }
test('已有冻结图按文章语言产生保护性终点；显式文案和路径标识保持原值',async()=>{
  const step:Step={id:'work',actor:'professional',scope:'restricted',kind:'step',title:'Check the cable',body:'Ask a technician to inspect the cable.',requires:{powerOff:'confirmed'},actions:[]};
  const graph:FlowGraph={title:'Error 9',description:'Check the display',applicability:'Series A',entry:'work',steps:[step],service:{ticket:'',store:''}};
  assert.equal(articleLocale(graph),'en');
  const view=await resolveStepWithMedia(graph,[],async()=>new Set());
  assert.equal(view.title,'Stop troubleshooting and contact support');
  assert.equal(view.body,view.title);
  assert.deepEqual(view.actions.map(a=>[a.id,a.label]),[['service-ticket','Submit a service ticket'],['service-store','Find a service center']]);
  assert.equal(resolveStep(graph,[{stepId:'work',actionId:'service-store'}]).title,view.actions[1].label);
  delete step.requires;
  assert.equal(resolveStep(graph,[]).body,step.body);
  assert.equal(resolveStep(graph,[]).professionalRisk,true);
  step.actor='owner';step.kind='stop';step.scope='general';
  assert.equal(resolveStep(graph,[]).title,step.title);
  step.customButtons=true;step.actions=[{id:'authored',type:'ticket',label:'Contact your distributor'}];
  assert.equal(resolveStep(graph,[]).actions[0].label,'Contact your distributor');
  assert.equal(articleLocale({title:'点检 G3',steps:[{body:'检查电源和显示屏。'}]}),'zh');
  assert.equal(articleLocale({title:'G3',steps:[{body:'Vérifiez que le véhicule est éteint et que les roues sont libres.'}]}),'fr');
  assert.equal(articleLocale({language:'ja-JP'}),'ja');
});
test('词表外语种的回退文案经过筛选且随送审和发布图保留',()=>{
  const graph=sample();
  graph.language='pl-PL';
  graph.readerService={stop:'Przerwij diagnostykę i skontaktuj się z serwisem',ticket:'Zgłoś naprawę',store:'Znajdź serwis',purchase:'Kup części',
    riskTitle:'Uwaga przy naprawie',riskBody:'Przed rozpoczęciem przeczytaj instrukcje bezpieczeństwa.'};
  get(graph,graph.entry).requires={powerOff:'confirmed'};
  const released=engineerView(graph);
  assert.equal(released.language,'pl');
  assert.deepEqual(released.readerService,graph.readerService);
  assert.deepEqual(professionalRiskNotice(released),{title:graph.readerService.riskTitle,body:graph.readerService.riskBody});
  assert.equal(resolveStep(released,[]).title,graph.readerService.stop);
  graph.readerService.riskBody='<p>unusable</p>';
  assert.deepEqual(professionalRiskNotice(graph),professionalRiskNotice('en'));
  assert.equal(serviceCopy(graph).ticket,graph.readerService.ticket);
  graph.readerService.stop='<script>';
  assert.equal(articleServiceText(graph),undefined);
  assert.equal(serviceCopy(graph).stop,serviceCopy('en').stop);
});
test("正文引用只展示本步获准的图片和原文视频，缺少必需素材时收起正文",()=>{
  const g=sample(), s=get(g,g.entry);
  const url="https://media.example.com/demo.mp4";
  s.body="第一段。\n\n- 项目一\n- 项目二";
  s.media=[{assetId:"photo",kind:"image",required:false,alt:"图片"}];
  s.supplements=[{kind:"video",title:"示范",url,posterAssetId:"photo"}];
  s.bodyLayout=[{type:"paragraph",text:"第一段。"},{type:"link",url},{type:"list",ordered:false,items:["项目一","项目二"]},{type:"asset",assetId:"photo"}];
  assert.deepEqual(resolveStep(g,[],new Set(["photo"])).bodyLayout,s.bodyLayout);
  assert.deepEqual(resolveStep(g,[]).bodyLayout,s.bodyLayout.slice(0,-1));
  assert.equal(resolveStep(g,[],new Set(["photo"])).supplements?.[0].posterAssetId,"photo");
  assert.equal(resolveStep(g,[]).supplements?.[0].posterAssetId,undefined);
  const legacy={...s.supplements[0],kind:undefined,posterUrl:"https://media.example.com/cover.jpg"};
  s.supplements=[legacy];
  assert.ok(!preflight(g).some(f=>f.code==="body_layout" || f.code==="supplement"));
  assert.equal(resolveStep(g,[]).supplements?.[0].posterUrl,legacy.posterUrl);
  assert.deepEqual(engineerView(g).steps.find(step=>step.id===s.id)?.bodyLayout,s.bodyLayout);
  s.media[0].required=true;
  const blocked=resolveStep(g,[]);
  assert.equal(blocked.kind,"stop");
  assert.doesNotMatch(JSON.stringify(blocked),/media\.example|第一段/);
  s.bodyLayout.push({type:"link",url:"https://elsewhere.example/unknown"});
  assert.ok(preflight(g).some(f=>f.code==="body_layout"));
});
const answers = (...pairs: [string,string][]): Answer[] => pairs.map(([stepId,actionId]) => ({stepId,actionId}));
const toModel = answers(["switch","switch-yes"]);
const unknownModel = [...toModel, ...answers(["model","model-unknown"])];
const toObserved = [...unknownModel, ...answers(["panel","panel-clear"])];
const approved = { editor: "test-reviewer", note: "模拟结束条件" };
function endingGraph(): FlowGraph {
  const g = sample();
  const s = get(g,"observed");
  g.steps.push({
    ...s, id:"conditions-met", title:"确认结束条件", body:"模拟测试结束确认",
    requires:{codeCleared:"confirmed",abnormal:"denied"},actions:[{
      id:"confirm-resolution", type:"resolved", label:"已解决", target:"resolved", evidence:approved
    }]
  },{
    ...s, id:"resolved", kind:"resolved", title:"已解决",body:"已确认模拟结束条件",
    end:{approved:true, requires:{codeCleared:"confirmed",abnormal:"denied"}, evidence:approved}, actions:[]
  });
  s.actions.find(a => a.id === "symptom-none")!.target = "conditions-met";
  return g;
}
test("模拟报警留下观察记录，异常仍在、未知或未核准结束时均转售后", () => {
  const g = sample();
  assert.deepEqual(preflight(g), []);
  assert.equal(resolveStep(g,toObserved).title,"仪表当前未显示 14 号报警");
  for (const selected of ["symptom-still","symptom-unsure","symptom-none"]) {
    const path = [...toObserved, ...answers(["observed",selected])];
    const view = resolveStep(g,path);
    assert.equal(view.kind,"stop");
    assert.match(view.body,/仪表当前未显示/);
    assert.deepEqual(view.actions.map(a => a.type),["ticket","store"]);
    assert.ok(!JSON.stringify(view).includes("恢复骑行"));
    const contact=resolveStep(g,[...path,...answers(["observed-stop","service-ticket"])]);
    assert.equal(contact.url,undefined);
    assert.equal(contact.linkState,"missing");
  }
});
test("保留车型分支，专业或受限标记显示风险，原有专业路径可以继续执行", () => {
  const g=sample();
  assert.equal(resolveStep(g,[...toModel, ...answers(["model","model-a"])]).stepId,"model-check");
  const changed = resolveStep(g,unknownModel);
  assert.equal(changed.stepId, "panel");
  assert.doesNotMatch(JSON.stringify(changed), /校准结果|专业人员内部模拟/);
  assert.throws(() => resolveStep(g,[...unknownModel,...answers(["model-check","calibration-checked"])]),PathError);
  const internalPath = [...unknownModel, ...answers(["panel","panel-alarm"])];
  const professional=get(g,"engineer");
  professional.safety='先确认安全条件';
  for (const [actor,scope] of [["professional","general"],["owner","restricted"]] as const) {
    professional.actor=actor;professional.scope=scope;
    const page=resolveStep(g,internalPath);
    assert.equal(page.kind,"step");assert.equal(page.professionalRisk,true);
    assert.equal(page.body,professional.body);assert.equal(page.safety,professional.safety);
    assert.equal(page.actions[0].id,"internal-service");
    assert.equal(resolveStep(g,[...internalPath,...answers(["engineer","internal-service"])]).stepId,"support");
    assert.throws(()=>resolveStep(g,[...internalPath,...answers(["engineer","made-up"])]),PathError);
    if(actor==="professional")assert.equal(resolveStep(g,[...internalPath,...answers(["engineer","service-ticket"])]).acceptedAnswers,internalPath.length);
  }
  assert.equal(changed.professionalRisk,undefined);
  assert.doesNotMatch(JSON.stringify(publicSummary(g)), /专业人员内部模拟|校准结果|editor|requires/);
  assert.match(JSON.stringify(engineerView(g)), /专业人员内部模拟/);
});
test("真正满足核准结束条件后才能确认结束", () => {
  const g=endingGraph();
  assert.deepEqual(preflight(g),[]);
  const ended=[...toObserved, ...answers(["observed","symptom-none"],["conditions-met","confirm-resolution"])];
  assert.equal(resolveStep(g,ended).kind,"resolved");
  assert.throws(() => resolveStep(g,[...toObserved,...answers(["conditions-met","confirm-resolution"])]),PathError);
  get(g,"resolved").end!.approved=false;
  assert.ok(preflight(g).some(i=>i.code==="end"));
  assert.equal(resolveStep(g,ended.slice(0,-1)).kind,"stop");
  assert.throws(() => resolveStep(g,ended),PathError);
});
test("前置凭证无法确认时停止，三种事实在分支汇合时分别核验", () => {
  const g=sample();
  assert.equal(resolveStep(g,answers(["switch","switch-no"],["credential","credential-none"])).kind,"ticket");
  assert.equal(resolveStep(g,answers(["switch","switch-no"],["credential","credential-unsure"])).kind,"stop");
  // Rewire all incoming panel branches to a model-restricted instruction.
  const s=get(g,"panel");
  s.scope="restricted"; s.requires={modelA:"confirmed"};
  const errors=preflight(g).filter(i=>i.code==="missing_fact");
  assert.ok(errors.some(i=>i.stepId==="panel" && i.path?.includes("model-unknown")));
  assert.ok(errors.some(i=>i.stepId==="panel" && i.path?.includes("model-other")));
  assert.equal(resolveStep(g,unknownModel).kind,"stop");
  s.stopWhen={modelA:"unknown"};
  assert.equal(resolveStep(g,unknownModel).kind,"stop");
  assert.doesNotMatch(resolveStep(g,unknownModel).body,/测试记录中的仪表/);
});
test("专业结果可执行核准的后续按钮，缺少前提或必需素材时停止",()=>{
  const g=endingGraph();
  const end=get(g,"resolved");
  const after:Step={...end,id:"after",kind:"stop",end:undefined,requires:undefined,title:"后续服务",customButtons:true,actions:[]};
  g.steps.push(after);
  end.actions=[{id:"aftercare",type:"continue",label:"查看后续服务",target:after.id,evidence:approved}];
  const route=[...toObserved,...answers(["observed","symptom-none"],["conditions-met","confirm-resolution"])];
  assert.deepEqual(preflight(g),[]);
  assert.equal(resolveStep(g,[...route,...answers(["resolved","aftercare"])]).stepId,after.id);
  end.actor="professional";
  assert.equal(resolveStep(g,route).professionalRisk,true);
  assert.equal(resolveStep(g,route).kind,"resolved");
  assert.equal(resolveStep(g,[...route,...answers(["resolved","aftercare"])]).stepId,after.id);
  for(const change of [{requires:{lock:"confirmed"}},{stopWhen:{risk:"unknown"}},
    {media:[{assetId:"missing",required:true,alt:"原图"}]}]) {
    const stopped=structuredClone(g);
    Object.assign(get(stopped,"resolved"),change);
    const path="requires" in change || "stopWhen" in change ? route.slice(0,-1):route;
    const view=resolveStep(stopped,path);
    assert.equal(view.kind,"stop");
    assert.deepEqual(view.actions.map(a=>a.type),["ticket","store"]);
    const attempted=[...path,...answers([view.stepId,"aftercare"])];
    if("media" in change) {
      const paused=resolveStep(stopped,attempted);
      assert.equal(paused.kind,"stop");
      assert.equal(paused.acceptedAnswers,path.length);
    } else assert.throws(()=>resolveStep(stopped,attempted),PathError);
  }
});
test("在安全确认的拒绝页新增跳转，仍须满足目标前提，拒绝页不能代为确认",()=>{
  const base={kind:"step" as const,actor:"owner" as const,scope:"general" as const,body:"说明",evidence:approved};
  const g:FlowGraph={...sample(),entry:"gate",steps:[
    {...base,id:"gate",title:"安全确认",actions:[
      {id:"yes",label:"已确认",type:"continue",target:"work",sets:{ready:"confirmed"},evidence:approved},
      {id:"no",label:"未满足",type:"continue",target:"declined",evidence:approved}]},
    {...base,id:"declined",kind:"stop",title:"停止检查",customButtons:true,actions:[
      {id:"try",type:"continue",label:"查看后续步骤",target:"work",evidence:approved}]},
    {...base,id:"work",title:"受限检查",scope:"restricted",requires:{ready:"confirmed"},actions:[
      {id:"contact",label:"提交工单",type:"ticket"}]}
  ]};
  const bypass=answers(["gate","no"],["declined","try"]);
  assert.ok(preflight(g).some(i=>i.code==="missing_fact" && i.stepId==="work"));
  for(const forgedProof of [false,true]) {
    if(forgedProof) {
      get(g,"declined").actions[0].sets={ready:"confirmed"};
      assert.ok(preflight(g).some(i=>i.code==="facts" && i.stepId==="declined"));
    }
    const blocked=resolveStep(g,bypass);
    assert.equal(blocked.kind,"stop");
    assert.deepEqual(blocked.actions.map(a=>a.type),["ticket","store"]);
    assert.throws(()=>resolveStep(g,[...bypass,...answers(["work","contact"])]),PathError);
  }
  assert.equal(resolveStep(g,answers(["gate","yes"])).kind,"step");
});

test("独立的完成页只表示流程结束，前置条件和素材失效仍生成安全停止页",()=>{
  const g=sample(),s:Step={...g.steps[0],id:'end',kind:'complete',title:'排障完成',body:'本次操作已记录。',actions:[]};
  g.steps=[s];g.entry=s.id;g.service={ticket:'',store:''};
  assert.deepEqual(preflight(g,undefined,true),[]);
  assert.equal(resolveStep(g,[]).kind,'complete');assert.deepEqual(resolveStep(g,[]).actions,[]);
  s.requires={safe:'confirmed'};
  assert.ok(preflight(g,undefined,true).some(i=>i.code==='missing_fact'));
  const blocked=resolveStep(g,[]);
  assert.equal(blocked.kind,'stop');assert.ok(blocked.actions.every(a=>!a.url && a.linkState==='missing'));
  delete s.requires;s.media=[{assetId:'vid',required:true,alt:'示例动作'}];
  assert.deepEqual(new Set(preflight(g,undefined,true).map(i=>i.code)),new Set(['ticket_url','store_url']));
  assert.equal(resolveStep(g,[]).kind,'stop');assert.equal(resolveStep(g,[],new Set(['vid'])).kind,'complete');
});
test("工作台与车主根据完整域名区分演示服务入口与真实 HTTPS 入口",()=>{
  for(const host of ['service.invalid','EXAMPLE.COM','service.example.org.','sub.example.net','samples.example','localhost','one.test','127.0.0.1']){
    const raw='https://'+host+'/help';assert.equal(serviceState(raw),'demo');assert.equal(serviceHref(raw),null);
  }
  assert.equal(serviceState(''),'missing');
  for(const raw of ['http://support.fleet.internal/','https:foo','https://u@domain.com','javascript:void(0)']){
    assert.equal(serviceState(raw),'invalid');assert.equal(serviceHref(raw),null);
  }
  const live='https://notexample.com/service?region=CN';
  assert.equal(serviceState(live),'ready');assert.equal(serviceHref(live),live);
});

test("必需教材缺失即停止，授权不可变 ID 只随可见步骤返回", () => {
  const g=sample();
  const s=get(g,"model-check");
  s.media=[{assetId:"fixed1",required:true,alt:"核准教材"},{assetId:"supp",required:false,alt:"补充插图"}];
  const path=[...toModel,...answers(["model","model-a"])];
  const missing=resolveStep(g,path);
  assert.equal(missing.kind,"stop"); assert.deepEqual(missing.media,[]);
  const readable=resolveStep(g,path,new Set(["fixed1"]));
  assert.equal(readable.kind,"step");
  assert.deepEqual(readable.media,[s.media[0]]);
  assert.deepEqual(resolveStep(g,unknownModel,new Set(["fixed1","supp"])).media,[]);
});
test("条件满足前停用结束操作，停止条件优先于结束事实", () => {
  const g=endingGraph();
  const path=[...toObserved,...answers(["observed","symptom-none"])];
  get(g,"resolved").stopWhen={codeCleared:"confirmed"};
  assert.equal(resolveStep(g,path).kind,"stop");
  assert.throws(()=>resolveStep(g,[...path,...answers(["conditions-met","confirm-resolution"])]),PathError);
});
test("伪造答案、客户端事实、终点后的路径均被拒绝", () => {
  const g=sample();
  for (const bad of [null, {}, ["switch-yes"], [{stepId:"switch",actionId:"switch-yes",facts:{modelA:"confirmed"}}],
      [...toModel, ...answers(["panel","panel-clear"])],
      answers(["switch","switch-no"],["credential","credential-none"],["credential","credential-present"])]) {
    assert.throws(()=>resolveStep(g,bad),(err: any)=>err.status===422);
  }
});
test("阻止循环、悬空、孤立、重复按钮、未处理缺口及不匹配的原文短引文", () => {
  const g=sample();
  get(g,"model").actions[0].target="model"; assert.ok(preflight(g).some(i=>i.code==="cycle"));
  get(g,"model").actions[0].target="missing"; assert.ok(preflight(g).some(i=>i.code==="target"));
  get(g,"model").actions[0].target="panel"; assert.ok(preflight(g).some(i=>i.code==="orphan"));
  const h=sample();
  h.gaps=["缺少限制依据"]; get(h,"panel").actions[0].id="switch-yes";
  get(h,"switch").evidence={blockId:"blk1",quote:"原文不含此内容"};
  const codes=new Set(preflight(h,[{id:"blk1",text:"模拟内容"}]).map(i=>i.code));
  assert.deepEqual(codes,new Set(["duplicate_action","gap","evidence"]));
});
test("多次分合后只保留仍影响后续前提的事实", () => {
  const g=sample();
  g.steps=[];
  for(let i=0;i<40;i++){
    const terminal=i===39;
    const s:Step={id:"s"+i,actor:"owner",scope:"general",kind:terminal?"stop":"step",
      title:"模拟观察",body:"模拟结果",evidence:approved,actions:[]};
    if(!terminal) for(const value of ["confirmed","denied"] as const) s.actions.push({
      id:"a"+i+value,type:"continue",label:value,evidence:approved,target:"s"+(i+1),sets:{["x"+i]:value}
    });
    g.steps.push(s);
  }
  g.entry="s0";
  assert.deepEqual(preflight(g),[]);
});

test("汇合后隐藏车型未知者的专属答案，改选后原答案不可重放", () => {
  const g=sample();
  const known=[...toModel,...answers(["model","model-a"],["model-check","calibration-checked"])];
  const next=answers(["panel","panel-model-record"]);
  assert.equal(resolveStep(g,[...known,...next]).stepId,"model-record");
  assert.ok(!resolveStep(g,unknownModel).actions.some(a=>a.id==="panel-model-record"));
  assert.throws(()=>resolveStep(g,[...unknownModel,...next]),PathError);
});
test("补充网页只随准入步骤返回，移除后独立正文完整且不可用作操作必需素材", () => {
  const g=sample();
  const s=get(g,"model-check");
  const known=[...toModel,...answers(["model","model-a"])];
  const authorized=resolveStep(g,known);
  assert.equal(authorized.supplements?.[0].title,"车型 A 校准教程（测试链接）");
  assert.doesNotMatch(JSON.stringify(resolveStep(g,unknownModel)), /training\.example/);
  assert.doesNotMatch(JSON.stringify(publicSummary(g)), /training\.example/);
  s.supplements=undefined;
  assert.equal(resolveStep(g,known).body,authorized.body);
  s.supplements=[{title:"非法协议",url:"file:///private"}];
  assert.ok(preflight(g).some(i=>i.code==="supplement"));
  s.supplements=[{title:"教程",url:"https://example.com/video",required:true} as any];
  assert.ok(preflight(g).some(i=>i.code==="supplement"));
});

test("异步验材仅访问准入路径，必需文件失效时从历史答案定位首个停止步骤", async () => {
  const g=sample();
  for(const stepId of ["switch","model-check","engineer"]) get(g,stepId).media=[
    {assetId:stepId+"-asset",required:true,alt:"测试图"}
  ];
  const reads:string[]=[];
  const load = async (refs: readonly {assetId:string}[]) => {
    const ids=refs.map(ref=>ref.assetId);
    reads.push(...ids);
    return new Set(ids);
  };
  const internalPath=[...unknownModel,...answers(["panel","panel-alarm"])];
  assert.equal((await resolveStepWithMedia(g,internalPath,load)).kind,"step");
  assert.deepEqual(reads,["switch-asset","engineer-asset"]);
  const paused=await resolveStepWithMedia(g,internalPath,async()=>new Set());
  assert.equal(paused.kind,"stop"); assert.equal(paused.stepId,"switch");
  assert.equal(paused.acceptedAnswers,0);
  assert.equal((await resolveStepWithMedia(g,answers(["switch","service-store"]),async()=>new Set())).kind,"store");
  await assert.rejects(resolveStepWithMedia(g,answers(["switch","xyz"]),async()=>new Set()),PathError);
  reads.length=0;
  get(g,"model-check").media!.push({assetId:"switch-asset",required:false,alt:"已验证的测试图"});
  const known=[...toModel,...answers(["model","model-a"])];
  assert.equal((await resolveStepWithMedia(g,known,load)).kind,"step");
  assert.deepEqual(reads,["switch-asset","model-check-asset"]);
});
test("工程师发布图仅含冻结的技术字段，清除草稿及模型附加信息", () => {
  const g=sample();
  Object.assign(g,{privateSource:"private-attachment"});
  Object.assign(get(g,"switch"),{aiNotes:"private-prompt"});
  Object.assign(get(g,"switch").actions[0],{reviewNotes:"private-comment"});
  const frozen=engineerView(g);
  assert.deepEqual(preflight(frozen),[]);
  assert.doesNotMatch(JSON.stringify(frozen), /private-attachment|private-prompt|private-comment/);
});
