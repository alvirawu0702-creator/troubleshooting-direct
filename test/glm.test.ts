import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync,readdirSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test,{type TestContext} from 'node:test';
import {openAdminSettings} from '../src/admin-settings.ts';
import {initializeAdminGenerations} from '../src/admin-generations.ts';
import {initializeLibrary,editArticleDraft} from '../src/admin-library.ts';
import {configureFlow,decide,submit} from '../src/flows.ts';
import {migrate} from '../src/db.ts';
import {DEFAULT_GLM_MODEL,GLM_ENDPOINT,GlmTransportError,glmClient} from '../src/glm.ts';
import {prepareVisualGraph,PATH_TEMPLATE,PREVIOUS_FULL_TEMPLATE,RULES_TEMPLATE,BODY_TEMPLATE,COMPLETION_TEMPLATE,LANGUAGE_TEMPLATE,VISUAL_TEMPLATE,EXCERPT_VISUAL_TEMPLATE} from '../src/glm-draft.ts';
import {preflight,resolveStep} from '../src/graph.ts';
import {getImport,queueFullDocumentModel,queueModel,runIntakeJob,setPolicy} from '../src/intake.ts';
import {testDb,testService} from './test-db.ts';
import {serviceState,serviceHref} from '../admin/service-links.js';

function settingsDirectory(t:TestContext) {
  const prefix=join(tmpdir(),'flow-glm-test-');
  const path=mkdtempSync(prefix);
  t.after(()=>{assert.ok(path.startsWith(prefix));rmSync(path,{recursive:true,force:true});});
  return path;
}

test('settings survive reopening, conceal credentials and invalidate approved GLM executions upon rotation',async t=>{
  const path=settingsDirectory(t);
  const store=openAdminSettings(path);
  const key='fixture-only-synthetic-glm-credential';
  assert.equal(store.glmStatus().available,false);
  assert.throws(()=>store.glmExecution(),{status:409});
  assert.throws(()=>store.saveGlm({apiKey:key+'\nunsafe'}),{status:422});
  const initial=store.saveGlm({apiKey:key});
  assert.equal(initial.model,DEFAULT_GLM_MODEL);
  assert.equal(initial.available,true);
  assert.ok(initial.settingsVersion);
  assert.equal(JSON.stringify(initial).includes(key),false);
  store.writeSecret('feishu',{secret:'fixture-only-synthetic-feishu-credential'});
  const reopened=openAdminSettings(path);
  assert.deepEqual(reopened.glmStatus(),initial);
  assert.equal(reopened.readSecret<{secret:string}>('feishu')?.secret,'fixture-only-synthetic-feishu-credential');
  for (const filename of readdirSync(join(path,'settings'))) {
    assert.doesNotMatch(readFileSync(join(path,'settings',filename)).toString('utf8'),/fixture-only-synthetic/);
  }
  let calls=0;
  const execution=store.glmExecution(async()=>{calls++; return Response.json({});});
  assert.deepEqual(store.saveGlm({model:initial.model}),initial);
  const updated=reopened.saveGlm({model:'glm-4.7'});
  assert.equal(updated.available,true);
  assert.notEqual(updated.settingsVersion,initial.settingsVersion);
  await assert.rejects(execution.callModel(GLM_ENDPOINT,[]),{status:409});
  assert.equal(calls,0);
  assert.equal(reopened.saveGlm({clearKey:true}).available,false);
  assert.equal(openAdminSettings(path).glmStatus().available,false);
  const feishuFile=join(path,'settings','feishu.sealed');
  const glmFile=join(path,'settings','glm.sealed');
  writeFileSync(glmFile,readFileSync(feishuFile));
  assert.throws(()=>store.glmStatus(),{status:500});
});

test('official GLM client rejects redirects, malformed responses and credentials without leaking diagnostics',async()=>{
  const key='fixture-for-adapter';
  const denied=glmClient(DEFAULT_GLM_MODEL,()=>key,async()=>{
    return new Response('private diagnostics '+key,{status:401});
  });
  await assert.rejects(denied('https://other.invalid/',[]),{status:422});
  await assert.rejects(denied(GLM_ENDPOINT,[]),(error:any)=>error.status===502 && !error.message.includes(key));
  const invalid=glmClient(DEFAULT_GLM_MODEL,()=>key,async()=>Response.json({choices:[{message:{content:'broken'}}]}));
  await assert.rejects(invalid(GLM_ENDPOINT,[]),{status:422});
  const tooLong=glmClient(DEFAULT_GLM_MODEL,()=>key,async()=>Response.json({error:{message:'Maximum context length exceeded'}},{status:400}));
  await assert.rejects(tooLong(GLM_ENDPOINT,[]),{status:422,message:/超出.*上下文/});
});

test('finish reasons report output exhaustion, content review and service interruption without exposing provider text',async()=>{
  const cases=[
    {reason:'length',message:/输出长度上限/},
    {reason:'sensitive',message:/内容审核/},
    {reason:'content_filter',message:/内容审核/},
    {reason:'network_error',message:/模型服务报告网络异常/},
    {reason:'private upstream detail',message:/模型提前结束生成/}
  ];
  for (const {reason,message} of cases) {
    const client=glmClient('glm-5.2',()=>'fixture-key',async()=>Response.json({choices:[{finish_reason:reason}]}));
    await assert.rejects(client(GLM_ENDPOINT,[]),(e:any)=>{
      assert.equal(e.status,422);
      assert.match(e.message,message);
      assert.doesNotMatch(e.message,/private upstream detail/);
      return true;
    });
  }
});

test('only GLM-5.2 full-document requests receive the larger output and bounded reasoning settings',async()=>{
  const cases=[
    {model:'glm-5.2',template:VISUAL_TEMPLATE,max:32768,effort:'high'},
    {model:'glm-5.2',template:LANGUAGE_TEMPLATE,max:32768,effort:'high'},
    {model:'glm-5.2',template:COMPLETION_TEMPLATE,max:32768,effort:'high'},
    {model:'glm-5.2',template:BODY_TEMPLATE,max:32768,effort:'high'},
    {model:'glm-5.2',template:RULES_TEMPLATE,max:32768,effort:'high'},
    {model:'glm-5.2',template:PATH_TEMPLATE,max:32768,effort:'high'},
    {model:'glm-5.2',template:PREVIOUS_FULL_TEMPLATE,max:32768,effort:'high'},
    {model:'glm-5.2',template:EXCERPT_VISUAL_TEMPLATE,max:8192},
    {model:'glm-4.7-flash',template:VISUAL_TEMPLATE,max:16384},
    {model:'glm-5.1',template:VISUAL_TEMPLATE,max:8192}
  ];
  for (const {model,template,max,effort} of cases) {
    const client=glmClient(model,()=>'fixture-key',async(_url,init)=>{
      const payload=JSON.parse(String(init?.body));
      assert.equal(payload.max_tokens,max);
      const instructions=payload.messages[0].content;
      assert.equal(instructions.includes('入口处所有事实均为未知'),[VISUAL_TEMPLATE,LANGUAGE_TEMPLATE,COMPLETION_TEMPLATE,BODY_TEMPLATE,RULES_TEMPLATE,PATH_TEMPLATE].includes(template));
      assert.equal(instructions.includes('sourcePlan'),[VISUAL_TEMPLATE,LANGUAGE_TEMPLATE,COMPLETION_TEMPLATE,BODY_TEMPLATE,RULES_TEMPLATE].includes(template));
      assert.equal(instructions.includes('bodySourceIds'),[VISUAL_TEMPLATE,LANGUAGE_TEMPLATE,COMPLETION_TEMPLATE,BODY_TEMPLATE].includes(template));
      assert.equal(instructions.includes('kind=complete'),[VISUAL_TEMPLATE,LANGUAGE_TEMPLATE,COMPLETION_TEMPLATE].includes(template));
      assert.equal(instructions.includes('readerService'),[VISUAL_TEMPLATE,LANGUAGE_TEMPLATE].includes(template));
      assert.equal(instructions.includes('车主和维修人员共用完整排障路径'),template===VISUAL_TEMPLATE);
      assert.equal(instructions.includes('riskTitle'),template===VISUAL_TEMPLATE);
      assert.equal(instructions.includes('否则交给专业人员或设置停止节点'),template!==VISUAL_TEMPLATE);
      assert.equal(payload.reasoning_effort,effort);
      assert.deepEqual(payload.thinking,effort ? {type:'enabled'} : undefined);
      return Response.json({choices:[{finish_reason:'stop',message:{content:'{}'}}]});
    });
    await client(GLM_ENDPOINT,[],template);
  }
});

test('GLM allows a complete response after 90 seconds while enforcing a four-minute total deadline',async t=>{
  const controller=new AbortController();
  let deadlineMs=0;
  t.mock.method(AbortSignal,'timeout',(ms:number)=>{deadlineMs=ms;return controller.signal;});
  // Simulate the network finishing at 120s; no wall clock wait.
  const client=glmClient(DEFAULT_GLM_MODEL,()=>'fixture-key',async(_url,init)=>{
    assert.equal(init?.signal,controller.signal);
    if (120_000>=deadlineMs) controller.abort(new DOMException('expired','TimeoutError'));
    controller.signal.throwIfAborted();
    return Response.json({choices:[{message:{content:'{"title":"slow success"}'}}]});
  });
  const result=await client(GLM_ENDPOINT,[]);
  assert.equal(deadlineMs,240_000);
  assert.equal(result.suggestion.title,'slow success');
});

test('GLM transport errors distinguish network phases and never expose upstream diagnostics',async()=>{
  const secret='fixture-private-diagnostics';
  const cause=(code:string)=>Object.assign(new Error(secret),{code});
  const cases=[
    {error:new AggregateError([cause('ENOTFOUND')],secret),category:'glm_dns',status:503},
    {error:cause('EAI_AGAIN'),category:'glm_dns',status:503},
    {error:cause('UNABLE_TO_VERIFY_LEAF_SIGNATURE'),category:'glm_tls',status:503},
    {error:cause('ECONNREFUSED'),category:'glm_connect',status:503},
    {error:cause('UND_ERR_CONNECT_TIMEOUT'),category:'glm_connect_timeout',status:504},
    {error:new DOMException(secret,'TimeoutError'),category:'glm_response_timeout',status:504},
    {error:cause('UND_ERR_HEADERS_TIMEOUT'),category:'glm_response_timeout',status:504},
    {error:cause('ECONNRESET'),category:'glm_interrupted',status:503},
    {error:cause('UND_ERR_SOCKET'),category:'glm_interrupted',status:503,body:true},
    {error:cause('UND_ERR_BODY_TIMEOUT'),category:'glm_body_timeout',status:504,body:true},
    {error:new DOMException(secret,'TimeoutError'),category:'glm_body_timeout',status:504,body:true},
    {error:cause('UNKNOWN_'+secret),category:'glm_network',status:503}
  ];
  for (const {error,category,status,body} of cases) {
    const client=glmClient(DEFAULT_GLM_MODEL,()=>secret,async()=>{
      const failure=new TypeError(secret,{cause:error});
      if (!body) throw failure;
      return new Response(new ReadableStream({start(controller){controller.error(failure);}}));
    });
    await assert.rejects(client(GLM_ENDPOINT,[]),(e:unknown)=>{
      assert.ok(e instanceof GlmTransportError);
      assert.equal(e.category,category);
      assert.equal(e.status,status);
      assert.ok(!String(e.stack).includes(secret));
      assert.ok(!JSON.stringify(e).includes(secret));
      return true;
    });
  }
});

test('historical GLM jobs preserve the reviewed excerpt scope and original prompt on retry',async t=>{
  const store=openAdminSettings(settingsDirectory(t));
  store.saveGlm({apiKey:'fixture-model-key'});
  const db=await testDb();
  t.after(()=>db.close());
  await migrate(db);
  await db.query("INSERT INTO auth_members VALUES ('org','admin',ARRAY['admin'],true)");
  const quote='观察仪表状态。';
  const quotedWithPhone=quote+' 联系人：张某，13800138000。';
  const position={paragraph:2,cell:{table:1,row:3,column:1,span:1}};
  const blocks=[{id:'b1',text:quotedWithPhone+' 此句未获核准。',kind:'paragraph',word:position,url:'https://unapproved.invalid/private'},{id:'b2',text:'本块未获核准。'}];
  await db.query("INSERT INTO knowledge_imports(id,created_by,request_key,kind,title,source_key,source_hash,filename,state,blocks) VALUES('src','admin','request','text','测试','fixture','fixture','fixture.txt','ready',$1)",[JSON.stringify(blocks)]);
  let calls=0;
  const graph={title:'观察',description:'模拟观察',applicability:'测试',entry:'s',gaps:[],
    steps:[{id:'s',kind:'stop',actor:'owner',scope:'general',body:quote,title:'观察',evidence:{blockId:'b1',quote},actions:[]}]};
  const ctx=store.glmExecution(async (url,init)=>{
    calls++;
    assert.equal(url,GLM_ENDPOINT);
    assert.equal(init?.redirect,'error');
    assert.equal(new Headers(init?.headers).get('authorization'),'Bearer fixture-model-key');
    const payload=JSON.parse(String(init?.body));
    assert.deepEqual(payload.response_format,{type:'json_object'});
    assert.equal(payload.model,DEFAULT_GLM_MODEL);
    assert.match(payload.messages[0].content,/evidence/);
    const sent=JSON.parse(payload.messages[1].content);
    assert.deepEqual(sent.map((block:any)=>block.id),['b1']);
    assert.deepEqual(sent[0].word,position);
    assert.equal(sent[0].url,undefined);
    assert.match(sent[0].text,/\[已脱敏\]/);
    assert.doesNotMatch(sent[0].text,/未获核准|13800138000|张某/);
    return Response.json({model:'glm-4.7-flash',choices:[{finish_reason:'stop',message:{content:'```json\n'+JSON.stringify(graph)+'\n```'}}],
      usage:{prompt_tokens:84,completion_tokens:156}});
  });
  const policy={enabled:true,region:'cn',settingsVersion:ctx.settingsVersion,accountReview:'测试账号已复核',blocks:[{id:'b1',excerpts:[quotedWithPhone]}]};
  await assert.rejects(setPolicy(db,'src','admin',policy,'org'),{status:422});
  await setPolicy(db,'src','admin',policy,'org',ctx);
  const generation=await queueModel(db,'src','admin',{requestKey:'one'});
  assert.equal((await runIntakeJob(db,'model',generation,ctx.callModel,false,ctx)).state,'ready');
  const record=(await getImport(db,'src')).generations[0];
  assert.equal(record.policy_version,1);
  assert.equal(record.template_version,EXCERPT_VISUAL_TEMPLATE);
  assert.equal(record.model,DEFAULT_GLM_MODEL);
  assert.equal(record.usage.provider,'glm');
  assert.equal(record.usage.settingsVersion,ctx.settingsVersion);
  assert.equal(record.usage.estimatedCny,null);
  assert.equal(record.usage.input,84);
  const pending=await queueModel(db,'src','admin',{requestKey:'two'});
  store.saveGlm({apiKey:'rotated-fixture'});
  const updated=store.glmExecution();
  assert.equal((await runIntakeJob(db,'model',pending,updated.callModel,false,updated)).state,'blocked');
  assert.equal(calls,1);
});

test('public GLM generation sends every visible text block in order without redaction; provenance and model version are pinned',async t=>{
  const store=openAdminSettings(settingsDirectory(t));
  store.saveGlm({apiKey:'fixture-fulltext-key'});
  const db=await testDb();
  t.after(()=>db.close());await migrate(db);
  const publicContact='公开服务邮箱 service@example.org，地址 https://example.org/service';
  const textBlocks=[
    {id:'h',kind:'heading',text:'服务记录'},
    ...Array.from({length:258},(_,i)=>({id:'b'+i,kind:'paragraph',text:'普通资料。'.repeat(40)+i})),
    {id:'reference',kind:'link',text:publicContact,word:{paragraph:261},url:'https://target.example.org/'}
  ];
  const source=[textBlocks[0],{id:'image',kind:'image',text:'插图',assetId:'internal-image-id'},...textBlocks.slice(1)];
  await db.query("INSERT INTO knowledge_imports(id,created_by,request_key,kind,title,source_key,source_hash,filename,state,blocks) VALUES('src','admin','request','docx','全文','fixture','fixture','fixture.docx','ready',$1)",[JSON.stringify(source)]);
  let calls=0;
  const ctx=store.glmExecution(async (_url,init)=>{
    calls++;
    const messages=JSON.parse(String(init?.body)).messages;
    assert.match(messages[0].content,/完整正文/);
    assert.deepEqual(JSON.parse(messages[1].content),textBlocks.map(b=>{
      const {url:_,...expected}=b;return expected;
    }));
    const graph={title:'服务记录',description:'模拟记录',applicability:'模拟用例',entry:'s',gaps:[],
      steps:[{id:'s',kind:'step',actor:'owner',scope:'general',body:publicContact,title:'联系方式',customButtons:true,
        evidence:{blockId:'reference',quote:'service@example.org'},actions:[{id:'contact',type:'ticket',label:'联系服务',
          url:'https://unverified.example/tickets',sku:'unsourced',evidence:{blockId:'reference',quote:'service@example.org'}}]}]};
    return Response.json({choices:[{finish_reason:'stop',message:{content:JSON.stringify(graph)}}]});
  });
  const generation=await queueFullDocumentModel(db,'src','admin','one',ctx.settingsVersion);
  assert.deepEqual(await queueFullDocumentModel(db,'src','admin','one',ctx.settingsVersion),generation);
  assert.equal((await runIntakeJob(db,'model',generation,ctx.callModel,false,ctx)).state,'ready');
  assert.equal((await runIntakeJob(db,'model',generation,ctx.callModel,false,ctx)).state,'ready');
  assert.equal(calls,1);
  const record=(await getImport(db,'src')).generations[0];
  assert.equal(record.policy_version,null);assert.equal(record.template_version,VISUAL_TEMPLATE);
  assert.equal(record.suggestion.steps[0].customButtons,undefined);
  assert.deepEqual([record.suggestion.steps[0].actions[0].url,record.suggestion.steps[0].actions[0].sku],[undefined,undefined]);
  assert.equal(record.usage.inputMode,'full-document');assert.equal(record.usage.inputBlocks,textBlocks.length);
  assert.equal(record.usage.inputCharacters,textBlocks.reduce((n,b)=>n+b.text.length,0));
  const stale=await queueFullDocumentModel(db,'src','admin','two',ctx.settingsVersion);
  store.saveGlm({apiKey:'fixture-rotated'});
  const newer=store.glmExecution();
  assert.equal((await runIntakeJob(db,'model',stale,newer.callModel,false,newer)).state,'blocked');
});

test('视觉草稿保留明确分支并把悬空去向标成待确认，依据仍须逐字匹配',()=>{
  const evidence={blockId:'b1',quote:'读取测试记录'};
  const input={title:'仪表检查',description:'验证模拟记录',applicability:'模拟资料',entry:'读表',
    steps:[{id:'读表',title:'读表',kind:'step',actor:'owner',scope:'general',body:evidence.quote,evidence,
      actions:[{id:'选项',type:'continue',label:'有记录',target:2,evidence},{id:'选项',type:'continue',label:'无记录',target:'未确定',evidence}]},
    {id:2,kind:'stop',title:'结束检查',body:'保留记录',actor:'owner',scope:'general',evidence,actions:[]}]};
  const graph=prepareVisualGraph(input,'记录');
  assert.equal(graph.entry,graph.steps[0].id);
  assert.equal(graph.steps.length,3);
  const [confirmed,unknown]=graph.steps[0].actions;
  assert.equal(confirmed.target,graph.steps[1].id);
  assert.equal(unknown.target,graph.steps[2].id);
  assert.notEqual(confirmed.id,unknown.id);
  assert.equal(graph.steps[2].kind,'stop');
  assert.match(graph.gaps.join(''),/无记录.*待确认/);
  const service={ticket:'https://service.invalid/ticket',store:'https://service.invalid/store'};
  assert.ok(preflight({...graph,service},[{id:'b1',text:evidence.quote}]).some(issue=>issue.code==='gap'));
  assert.deepEqual(preflight({...graph,service,gaps:[]},[{id:'b1',text:evidence.quote}]),[]);
  assert.ok(preflight({...graph,service,gaps:[]},[{id:'b1',text:'无关原句'}]).some(issue=>issue.code==='evidence'));
});

test('全文生成可保存待核对的模型字段，预检会指出未核实的依据和模型自称的人工核准',()=>{
  const source=[{id:'b1',text:'观察屏幕提示。'}];
  const reference={blockId:'b1',quote:'屏幕提示'};
  const suggestion={title:'检查',description:'检查记录',applicability:'测试车型',entry:'s1',steps:[
    {id:'s1',kind:'decision',title:'查看提示',body:'查看当前记录',actor:'owner',scope:'general',evidence:reference,
      actions:[{id:'a1',type:'resolved',label:'完成',target:'s2',evidence:{editor:'模型',note:'已审核'}},
        {id:'a2',type:'ticket',label:'提交工单',evidence:{blockId:'b1',quote:'并不存在的文字'}}]},
    {id:'s2',kind:'resolved',end:{approved:true},title:'操作结束',body:'停止检查',actor:'owner',scope:'general'}
  ]};
  const graph=prepareVisualGraph(suggestion,'示例',source);
  assert.equal(graph.steps[1].kind,'stop');
  assert.deepEqual(graph.steps[1].actions,[]);
  assert.equal(graph.steps[1].end,undefined);
  assert.equal(graph.steps[1].evidence,null);
  assert.deepEqual(graph.steps[0].evidence,reference);
  assert.equal(graph.steps[0].actions[0].type,'continue');
  assert.equal(graph.steps[0].actions[0].target,'s2');
  assert.equal(graph.steps[0].actions[0].evidence,null);
  assert.equal(graph.steps[0].actions[1].evidence,null);
  assert.ok(graph.gaps.includes('步骤 s1 按钮 a2 的依据待核对'));
  assert.ok(graph.gaps.includes('步骤 s2 的依据待核对'));
  const review={...graph,gaps:[],service:{ticket:'https://service.invalid/ticket',store:'https://service.invalid/store'}};
  assert.equal(preflight(review,source).filter(p=>p.code==='evidence').length,3);
  const dangling=structuredClone(review);
  dangling.steps[0].actions[0].target='missing';
  assert.ok(preflight(dangling,source).some(p=>p.code==='target'));
  for (const item of [graph.steps[1],...graph.steps[0].actions]) item.evidence={editor:'reviewer',note:'人工核对示例'};
  assert.deepEqual(preflight(review,source),[]);
});

test('全文草稿标注未确认的 technicalSkills 路径，可交人工审批，历史片段任务仍严格校验',async t=>{
  const db=await testDb();
  t.after(()=>db.close());
  await migrate(db);
  await initializeLibrary(db);
  const editor={tenant:'org',id:'author'};
  await db.query("INSERT INTO auth_members VALUES ('org','author',ARRAY['admin'],true),('org','reviewer',ARRAY['reviewer'],true)");
  const qualification='已确认具备技能时，查看模拟训练记录。否则联系门店。';
  const record='查看模拟训练记录后，提交工单。';
  const blocks=[{kind:'paragraph',id:'b1',text:qualification},{kind:'paragraph',id:'b2',text:record}];
  await db.query(`INSERT INTO knowledge_imports(id,created_by,request_key,kind,title,source_key,source_hash,filename,state,blocks)
    VALUES ('training','author','import','text','训练资料','test','test','test.txt','ready',$1)`,[JSON.stringify(blocks)]);
  const qualificationRef={blockId:'b1',quote:qualification}, recordRef={blockId:'b2',quote:record};
  const requirement={technicalSkills:'confirmed'};
  const graph={title:'训练流程',description:'核对模拟练习条件',applicability:'模拟材料',
    entry:'qualification',gaps:[],steps:[
      {id:'qualification',kind:'step',title:'核对技能',body:qualification,actor:'owner',scope:'general',evidence:qualificationRef,
        actions:[{id:'qualified',type:'continue',label:'已具备',target:'training-record',evidence:qualificationRef},
          {id:'other',type:'store',label:'联系门店',evidence:qualificationRef}]},
      {id:'training-record',kind:'step',title:'查看训练记录',body:record,actor:'owner',scope:'restricted',requires:requirement,evidence:recordRef,
        actions:[{id:'ticket',type:'ticket',label:'提交工单',evidence:recordRef}]}
    ]};
  const store=openAdminSettings(settingsDirectory(t));
  const config=store.saveGlm({apiKey:'fixture-path-condition'});
  let calls=0;
  const ctx=store.glmExecution(async url=>{
    assert.equal(url,GLM_ENDPOINT);
    calls++;
    return Response.json({choices:[{finish_reason:'stop',message:{content:JSON.stringify(graph)}}]});
  });
  const runs=await initializeAdminGenerations(db,{...store,glmExecution:()=>ctx});
  const payload={sourceId:'training',method:'ai',requestKey:'full-generation',configId:config.settingsVersion};
  await runs.submit(payload,editor,true);
  await runs.drain();
  const status=await runs.status(payload.requestKey,editor);
  assert.equal(status.state,'succeeded',status.error);
  assert.equal(calls,1);
  const draft=(await db.query('SELECT * FROM draft WHERE id=$1',[status.draftId])).rows[0];
  assert.equal(draft.state,'editing');
  assert.deepEqual(draft.graph.steps[1].requires,requirement);
  await configureFlow(db,editor.id,{service:testService},editor.tenant,draft.flow_id);
  assert.equal(draft.graph.steps[1].actor,'owner');
  assert.equal(draft.graph.steps[1].scope,'restricted');
  assert.equal(draft.graph.steps[0].actions[0].sets,undefined);
  assert.ok(draft.graph.gaps.some((s:string)=>s.includes('technicalSkills') && s.includes('查看训练记录')));
  const warning=draft.graph.pathWarnings.find((w:{code:string})=>w.code==='missing_fact');
  assert.equal(warning?.stepId,'training-record');
  assert.deepEqual(warning.path,['qualified']);
  assert.match(warning.message,/已具备/);
  assert.match(warning.message,/technicalSkills.*已确认/);
  const answers=[{stepId:'qualification',actionId:'qualified'}];
  const ownerView=resolveStep(draft.graph,answers);
  assert.equal(ownerView.kind,'stop');
  assert.notEqual(ownerView.body,record);

  const toReview=(revision:number)=>submit(db,draft.id,editor.id,{revision,reviewers:['reviewer']},editor.tenant);
  const sent=await toReview(draft.revision);
  assert.equal(sent.state,'pending');
  await decide(db,sent.id,'reviewer',{revision:draft.revision,decision:'returned',reason:'补充前提'},editor.tenant);
  const erased={...draft.graph,gaps:[],pathWarnings:[]};
  assert.ok(preflight(erased,blocks).some(p=>p.code==='missing_fact' && p.stepId==='training-record'));
  const pending=await editArticleDraft(db,draft.id,{graph:erased,revision:draft.revision+1},editor);
  assert.ok(pending.graph.gaps.includes(warning.message));

  const repaired=structuredClone(pending.graph);
  const editorialNote='适用车型还需要单独核对';
  repaired.gaps.push(editorialNote);
  repaired.steps[0].actions[0].sets={technicalSkills:'confirmed'};
  const saved=await editArticleDraft(db,draft.id,{revision:pending.revision,graph:repaired},editor);
  assert.deepEqual(saved.graph.gaps,[editorialNote]);
  assert.equal(saved.graph.pathWarnings?.length ?? 0,0);
  assert.deepEqual(saved.graph.steps[1].requires,requirement);
  const completed=await editArticleDraft(db,draft.id,{revision:saved.revision,graph:{...saved.graph,gaps:[]}},editor);
  assert.equal((await toReview(completed.revision)).state,'pending');

  await setPolicy(db,payload.sourceId,editor.id,{enabled:true,region:'cn',settingsVersion:config.settingsVersion,
    accountReview:'模拟账号已核对',blocks:blocks.map(b=>({id:b.id,excerpts:[b.text]}))},editor.tenant,ctx);
  const legacy=await queueModel(db,payload.sourceId,editor.id,{requestKey:'reviewed-excerpts'});
  await assert.rejects(runIntakeJob(db,'model',legacy,ctx.callModel,false,ctx),{status:422,message:/technicalSkills/});
  assert.equal(calls,2);
});

test('全文生成可编辑工单和门店按钮，服务按钮上的观察结果不能传给车主或放行另一条分支',async t=>{
  const db=await testDb();
  t.after(()=>db.close());
  await migrate(db);
  await initializeLibrary(db);
  const editor={tenant:'org',id:'author'};
  await db.query("INSERT INTO auth_members VALUES ('org','author',ARRAY['admin'],true),('org','reviewer',ARRAY['reviewer'],true)");
  const quote='确认记录后可查看详情，提交工单或联系门店。';
  const blocks=[{id:'b1',kind:'paragraph',text:quote}];
  await db.query(`INSERT INTO knowledge_imports(id,created_by,request_key,kind,title,source_key,source_hash,filename,state,blocks)
    VALUES ('options','author','import','text','记录','test','test','test.txt','ready',$1)`,[JSON.stringify(blocks)]);
  const evidence={blockId:'b1',quote};
  const required={recordSeen:'confirmed'};
  const serviceButtons=[
    {id:'ticket-empty',type:'ticket',label:'普通工单',sets:{},evidence},
    {id:'store-empty',type:'store',label:'普通门店',sets:{},evidence},
    {id:'ticket-value',type:'ticket',label:'记录工单',sets:{recordSeen:'denied'},when:required,evidence},
    {id:'store-value',type:'store',label:'记录门店',sets:required,when:required,evidence}
  ];
  const base={kind:'step',actor:'owner',scope:'general',body:quote,evidence};
  const graph={title:'查看记录',description:'查看已有记录',applicability:'模拟记录',entry:'check',gaps:[],steps:[
    {...base,id:'check',title:'确认记录',actions:[
      {id:'known',type:'continue',label:'确认有记录',target:'details',sets:required,evidence},
      {id:'unsure',type:'continue',label:'未确认',target:'details',evidence}]},
    {...base,id:'details',title:'查看详情',scope:'restricted',requires:required,actions:serviceButtons}
  ]};
  const settings=openAdminSettings(settingsDirectory(t));
  const {settingsVersion}=settings.saveGlm({apiKey:'fixture-service-button-observations'});
  const ctx=settings.glmExecution(async()=>Response.json({choices:[{finish_reason:'stop',message:{content:JSON.stringify(graph)}}]}));
  const runs=await initializeAdminGenerations(db,{...settings,glmExecution:()=>ctx});
  const request={sourceId:'options',method:'ai',requestKey:'service-buttons',configId:settingsVersion};
  await runs.submit(request,editor,true);
  await runs.drain();
  const status=await runs.status(request.requestKey,editor);
  assert.equal(status.state,'succeeded',status.error);
  const draft=(await db.query('SELECT * FROM draft WHERE id=$1',[status.draftId])).rows[0];
  assert.equal(draft.state,'editing');
  assert.deepEqual(draft.graph.steps[0].actions[0].sets,required);
  assert.deepEqual(draft.graph.steps[1].requires,required);
  const confirmed=[{stepId:'check',actionId:'known'}];
  const options=resolveStep(draft.graph,confirmed);
  assert.equal(options.kind,'step');
  for (const [index,button] of serviceButtons.entries()) {
    const saved=draft.graph.steps[1].actions[index];
    assert.equal(saved.id,button.id);
    assert.equal(Object.hasOwn(saved,'sets'),false);
    assert.deepEqual(saved.when,button.when);
    const notes=draft.graph.gaps.filter((note:string)=>note.includes('步骤 details 按钮 '+button.id));
    if (Object.keys(button.sets).length) {
      assert.ok(notes.some((note:string)=>note.includes(button.label) && note.includes('观察结果')));
    } else assert.deepEqual(notes,[]);
    const service=draft.graph.service[button.type],url=serviceHref(service);
    const destination=url?{url}:{linkState:serviceState(service)};
    assert.deepEqual(options.actions[index],{id:button.id,type:button.type,label:button.label,...destination});
    const terminal=resolveStep(draft.graph,[...confirmed,{stepId:'details',actionId:button.id}]);
    assert.equal(terminal.kind,button.type);
    assert.equal(terminal.url,url || undefined);
    assert.equal(terminal.linkState,destination.linkState);
    assert.deepEqual(terminal.actions,[]);
  }
  assert.equal(resolveStep(draft.graph,[{stepId:'check',actionId:'unsure'}]).kind,'stop');
  const edited=structuredClone(draft.graph);
  edited.title='核对记录';
  const saved=await editArticleDraft(db,draft.id,{graph:edited,revision:draft.revision},editor);
  assert.equal(saved.graph.title,edited.title);
  assert.ok(saved.graph.pathWarnings.some((w:{code:string;path:string[]})=>w.code==='missing_fact' && w.path.join()==='unsure'));
  assert.equal((await submit(db,draft.id,editor.id,{revision:saved.revision,reviewers:['reviewer']},editor.tenant)).state,'pending');
  await setPolicy(db,request.sourceId,editor.id,{enabled:true,region:'cn',settingsVersion,
    accountReview:'测试',blocks:[{id:'b1',excerpts:[quote]}]},editor.tenant,ctx);
  const legacy=await queueModel(db,request.sourceId,editor.id,{requestKey:'excerpt-buttons'});
  await assert.rejects(runIntakeJob(db,'model',legacy,ctx.callModel,false,ctx),{status:422,message:/观察事实/});
});

test('全文草稿保留继续按钮的合法观察结果，无法解释的内容只能通向待核对的停止步骤',()=>{
  const quote='确认后查看记录。';
  const evidence={blockId:'b1',quote};
  const blocks=[{id:'b1',text:quote}];
  const service={ticket:'https://service.invalid/ticket',store:'https://service.invalid/store'};
  const base={kind:'step',actor:'owner',scope:'general',title:'核对',body:quote,evidence};
  const action={type:'continue',target:'record',evidence};
  const mixedFacts={inspection:'confirmed',screen:'unknown',power:'denied',recordSeen:true};
  const input={title:'记录',description:'核对记录',applicability:'测试',entry:'initial',gaps:[],steps:[
    {...base,id:'initial',actions:[
      {...action,id:'seen',label:'原先有记录',target:'observe',sets:{recordSeen:'confirmed'}}]},
    {...base,id:'observe',actions:[
      {...action,id:'mixed',label:'核对状态',sets:mixedFacts},
      {...action,id:'bad-key',label:'未知的记录名',sets:{'无效 名称':'confirmed'}},
      {...action,id:'bad-shape',label:'无法读取的记录',sets:['recordSeen']}
    ]},
    {...base,id:'record',requires:{recordSeen:'confirmed'},actions:[{id:'ticket',label:'工单',type:'ticket',evidence}]}
  ]};
  const graph={...prepareVisualGraph(input,'模拟',blocks),service};
  const [mixed,...unreadable]=graph.steps[1].actions;
  const prior=[{stepId:'initial',actionId:'seen'}];
  assert.deepEqual(mixed.sets,{...mixedFacts,recordSeen:'unknown'});
  assert.equal(mixed.target,'record');
  assert.equal(resolveStep(graph,[...prior,{stepId:'observe',actionId:mixed.id}]).kind,'stop');
  for (const button of unreadable) {
    const next=graph.steps.find((s:{id:string})=>s.id===button.target);
    assert.equal(next?.kind,'stop');
    assert.deepEqual(next.actions,[]);
    assert.equal(resolveStep(graph,[...prior,{stepId:'observe',actionId:button.id}]).kind,'stop');
  }
  for (const button of graph.steps[1].actions)
    assert.ok(graph.gaps.some((note:string)=>note.includes('步骤 observe 按钮 '+button.id) && note.includes(button.label)));
  const issues=preflight(graph,blocks);
  assert.ok(issues.some(issue=>issue.code==='missing_fact' && issue.stepId==='record'));
  assert.deepEqual(issues.filter(issue=>!['gap','missing_fact'].includes(issue.code)),[]);
});

test('专业标记保留原文操作、分支和风险确认，受限标记本身不产生身份前提',()=>{
  const blocks=[
    {id:'note',text:'Note: If you choose to proceed, make sure you have the technical skills.'},
    {id:'check',text:'Step 1: Inspect the sensor'},
    {id:'calibrate',text:'Step 2: Calibrate the sensor'},
    {id:'finish',text:'Record the reading and submit a service ticket.'}
  ];
  const ref=(index:number)=>({blockId:blocks[index].id,quote:blocks[index].text});
  const model={title:'Sensor check',applicability:'Test sensor',description:'Test reading',entry:'check',language:'en',
    sourcePlan:{gates:[{kind:'risk',blockIds:['note'],before:['check','calibrate']}]},steps:[
      {id:'check',kind:'step',actor:'professional',scope:'general',title:blocks[1].text,body:'Inspect the sensor.',
        sourceBlockIds:['check'],evidence:ref(1),actions:[{id:'next',type:'continue',label:'Next',target:'calibrate',evidence:ref(2)}]},
      {id:'calibrate',kind:'step',actor:'owner',scope:'restricted',title:blocks[2].text,body:blocks[3].text,
        sourceBlockIds:['calibrate','finish'],evidence:ref(2),actions:[{id:'ticket',type:'ticket',label:'Submit a ticket',evidence:ref(3)}]}
    ]};
  const graph=prepareVisualGraph(model,'Sensor check',blocks);
  const step=(id:string)=>graph.steps.find((s:any)=>s.id===id);
  const gate=step(graph.entry),check=step('check'),calibrate=step('calibrate');
  assert.equal(gate.body,blocks[0].text);
  assert.equal(gate.actions[0].target,check.id);
  assert.equal(step(gate.actions[1].target).kind,'stop');
  assert.equal(check.actor,'professional');
  assert.equal(check.body,'Inspect the sensor.');
  assert.equal(check.actions[0].target,calibrate.id);
  assert.equal(calibrate.actor,'owner');
  assert.equal(calibrate.scope,'restricted');
  assert.equal(calibrate.body,blocks[3].text);
  assert.equal(calibrate.actions[0].type,'ticket');
  assert.deepEqual(check.requires,gate.actions[0].sets);
  assert.deepEqual(calibrate.requires,gate.actions[0].sets);
  assert.deepEqual(graph.gaps,[]);
  const oldGraph=prepareVisualGraph(model,'Sensor check',blocks,true,true,false);
  assert.equal(oldGraph.steps.find((s:any)=>s.id==='check').actor,'owner');
  assert.ok(oldGraph.gaps.some((s:string)=>s.includes('当前由专业人员执行')));
});

test('系统补建的停检步骤使用原文语言，孤立按钮的编辑诊断仍在 gaps 中',()=>{
  const make=(language:string,readerService?:object)=>prepareVisualGraph({
    language,readerService,title:'Guide',entry:'first',gaps:[],steps:[
      {id:'first',kind:'step',actor:'owner',scope:'general',title:'Inspect',body:'Inspect',
        actions:[{id:'next',label:'Continue',type:'continue',target:'missing'}]}
    ]
  },'Guide');
  const english=make('en');
  assert.equal(english.steps[1].body,'Stop troubleshooting and contact support');
  assert.ok(english.gaps.some((line:string)=>line.includes('下一步待确认')));
  const original={stop:'Przerwij diagnostykę i skontaktuj się z serwisem',ticket:'Zgłoś naprawę',store:'Znajdź serwis',purchase:'Kup części'};
  const polish=make('pl-PL',original);
  assert.deepEqual(polish.readerService,original);
  assert.equal(polish.steps[1].body,original.stop);
});
