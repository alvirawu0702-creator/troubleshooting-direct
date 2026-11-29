import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, rename, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer, type AddressInfo } from 'node:net';
import { setTimeout as pause } from 'node:timers/promises';
import test from 'node:test';
import {bootstrapLogin,preparePasswordWorkspace} from './test-db.ts';
import {defaultServiceLinks} from '../src/service-defaults.ts';

test('本地后台按原文生成、保存和重开草稿，重复生成去重，编辑冲突与跨站写入受阻', {timeout:60000}, async t=>{
  const portProbe=createServer();
  await new Promise<void>(resolve=>portProbe.listen(0,'127.0.0.1',resolve));
  const port=(portProbe.address() as AddressInfo).port;
  await new Promise<void>((resolve,reject)=>portProbe.close(e=>e?reject(e):resolve()));
  const origin='http://127.0.0.1:'+port;
  const dir=await mkdtemp(join(tmpdir(),'local-flow-admin-'));
  await preparePasswordWorkspace(dir);
  const launch=()=>spawn(process.execPath,['src/local-admin.ts'],{
    cwd:fileURLToPath(new URL('../',import.meta.url)),windowsHide:true,
    env:{...process.env,ADMIN_PORT:String(port),LOCAL_ADMIN_DATA_DIR:dir,NODE_ENV:'test',
      DATABASE_URL:'',S3_BUCKET:'',BAILIAN_REGION:'',BAILIAN_API_KEY:'',BAILIAN_POLICY_VERSION:'',
      FEISHU_APP_ID:'',FEISHU_APP_SECRET:'',FEISHU_TENANT_KEY:'',ADMIN_ORIGIN:'',APP_ORIGIN:''},
    stdio:['ignore','ignore','pipe']
  });
  let server=launch();
  async function stop(){
    if(server.exitCode===null && !server.signalCode) {
      const stopped=new Promise<void>(resolve=>server.once('close',()=>resolve()));
      server.kill();await stopped;
    }
  }
  t.after(async()=>{
    await stop();
    await rm(dir,{recursive:true,force:true,maxRetries:6,retryDelay:150});
  });
  async function login(){
    let stderr='';
    server.stderr.on('data',b=>{stderr+=b.toString();});
    for(let attempt=0;attempt<180;attempt++) {
      if(server.exitCode!==null) assert.fail('本地后台未启动 '+stderr);
      let res;
      try {res=await fetch(origin+'/admin/api/session');} catch {}
      if(res?.ok) {
        assert.equal((await res.json()).authenticated,false);
        const signed=await fetch(origin+'/admin/api/auth/password',{method:'POST',headers:{origin,'content-type':'application/json'},
          body:JSON.stringify(bootstrapLogin)});
        assert.equal(signed.status,200);
        const cookie=signed.headers.getSetCookie().map(v=>v.split(';')[0]).join('; ');
        const {csrf,mode,ai}=await (await fetch(origin+'/admin/api/session',{headers:{cookie}})).json();
        assert.ok(csrf);assert.equal(mode,'local');assert.equal(ai.available,false);
        return {cookie,origin,'x-csrf-token':csrf,'content-type':'application/json'};
      }
      await pause(100);
    }
    assert.fail('后台启动超时 '+stderr);
  }
  let headers=await login();
  async function request(path:string,body?:object,method='POST',status=200){
    const resp=await fetch(origin+'/admin/api/'+path,{method,headers,body:body===undefined?undefined:JSON.stringify(body)});
    const data=await resp.json();
    if(status===200) assert.ok(resp.ok,JSON.stringify(data)); else assert.equal(resp.status,status);
    return data;
  }
  assert.equal((await request('settings/accounts',undefined,'GET')).items.length,1);
  const account=await request('settings/accounts',{username:'qa.editor',password:'example-editor-login',role:'editor'});
  const passwordLogin=await fetch(origin+'/admin/api/auth/password',{method:'POST',headers:{origin,'content-type':'application/json'},
    body:JSON.stringify({username:'qa.editor',password:'example-editor-login'})});
  assert.equal(passwordLogin.status,200);
  const editorCookie=passwordLogin.headers.getSetCookie()[0].split(';')[0];
  assert.equal((await fetch(origin+'/admin/api/settings/accounts',{headers:{cookie:editorCookie}})).status,403);
  const editorSession=await (await fetch(origin+'/admin/api/session',{headers:{cookie:editorCookie}})).json();
  const definition=await (await fetch(origin+'/admin/api/workflow',{headers:{cookie:editorCookie}})).json();
  assert.equal(definition.revision,1);
  const postWorkflow=(auth:Record<string,string>)=>fetch(origin+'/admin/api/workflow',{method:'POST',headers:auth,
    body:JSON.stringify({revision:definition.revision,graph:definition.graph})});
  assert.equal((await postWorkflow({...headers,cookie:editorCookie,'x-csrf-token':editorSession.csrf})).status,403);
  assert.equal((await postWorkflow({...headers,'x-csrf-token':''})).status,403);
  assert.equal((await (await postWorkflow(headers)).json()).revision,1);
  assert.equal((await request('settings/accounts/'+account.id,{active:false,password:''},'PATCH')).active,false);
  assert.equal((await fetch(origin+'/admin/api/session',{headers:{cookie:editorCookie}}).then(r=>r.json())).authenticated,false);
  const source={kind:'text',title:'自检按钮（测试）',requestKey:'local-import-e2e',
    content:'步骤 1：核对指示灯\n观察测试记录中的指示灯。\n是 → 转到步骤 2\n无法确认 → 转售后\n步骤 2：核对模拟结果\n记录结果，等待工程师复核。'};
  const workflow=await request('workflow',undefined,'GET');
  assert.equal(workflow.lastRun,null);
  assert.equal(workflow.modelCallsPerGeneration,1);
  assert.equal(workflow.stages.filter((stage:any)=>stage.executor==='GLM').length,1);
  assert.ok(workflow.prompt.includes('evidence'));
  const denied=await fetch(origin+'/admin/api/imports',{method:'POST',headers:{...headers,origin:'https://other.invalid'},body:JSON.stringify(source)});
  assert.equal(denied.status,403);
  const imported=await request('imports',source);
  assert.ok(imported.id);assert.ok(imported.blocks.length>=3);
  const available=await request('imports?q='+encodeURIComponent('自检按钮'),undefined,'GET');
  assert.equal(available[0].id,imported.id);assert.equal(available[0].blocks,undefined);
  assert.equal((await request('imports/'+imported.id+'/prepare',{})).id,imported.id);
  const cmd={sourceId:imported.id,method:'local',requestKey:'local-generation-e2e'};
  const draft=await request('generate',cmd);
  assert.equal(draft.graph.title,source.title);assert.ok(draft.graph.steps.length>=2);
  assert.equal((await request('generate',cmd)).id,draft.id);
  const graph={...draft.graph,title:'测试草稿修订'};
  const saved=await request('drafts/'+draft.id,{revision:draft.revision,graph},'PATCH');
  assert.equal(saved.graph.title,graph.title);assert.ok(saved.revision>draft.revision);
  await request('drafts/'+draft.id,{revision:draft.revision,graph},'PATCH',409);
  const reopened=await request('drafts/'+draft.id,undefined,'GET');
  assert.equal(reopened.graph.title,graph.title);
  const visibilityRoute='flows/'+draft.flow_id+'/visibility';
  const disable={disabled:true,expectedRevision:0,expectedActiveId:null};
  const forged=await fetch(origin+'/admin/api/'+visibilityRoute,{method:'PATCH',headers:{...headers,'x-csrf-token':''},body:JSON.stringify(disable)});
  assert.equal(forged.status,403);
  const hidden=await request(visibilityRoute,disable,'PATCH');
  assert.deepEqual(hidden,{disabled:true,visibilityRevision:1,activeReleaseId:null});
  assert.deepEqual(await request(visibilityRoute,disable,'PATCH'),hidden);
  assert.equal((await request('drafts/'+draft.id,undefined,'GET')).revision,reopened.revision);
  await request(visibilityRoute,{...disable,disabled:false},'PATCH',409);
  assert.deepEqual(await request(visibilityRoute,{...disable,disabled:false,expectedRevision:1},'PATCH'),
    {disabled:false,visibilityRevision:2,activeReleaseId:null});
  const list=await request('drafts',undefined,'GET');
  assert.deepEqual(list.map((row:{id:string})=>row.id),[draft.id]);
  const secondSource=await request('imports',{...source,title:'独立文档 B',requestKey:'second-source'});
  const second=await request('generate',{...cmd,sourceId:secondSource.id,requestKey:'second-article'});
  const newVersion=await request('generate',{...cmd,flowId:draft.flow_id,requestKey:'second-version'});
  assert.notEqual(second.flow_id,draft.flow_id);assert.equal(newVersion.flow_id,draft.flow_id);
  let library=await request('flows',undefined,'GET');
  assert.equal(library.total,2);
  assert.equal(library.items.find((item:any)=>item.id===draft.flow_id).versions,2);
  const history=await request('flows/'+draft.flow_id+'/versions',undefined,'GET');
  assert.deepEqual(history.map((item:any)=>item.draftId),[newVersion.id,draft.id]);
  const destinations='settings/service-links';
  const defaults=await request(destinations,undefined,'GET');
  assert.deepEqual(defaults,defaultServiceLinks);
  const updatedLinks={ticket:'https://support.company.cn/tickets',store:'https://support.company.cn/stores',purchase:'https://shop.company.cn/parts'};
  const edit={...updatedLinks,expectedService:defaults};
  await request(destinations,{...edit,ticket:'http://support.company.cn/tickets'},'PATCH',422);
  await request(destinations,{...edit,store:'https://service.example.com/store'},'PATCH',422);
  await request(destinations,updatedLinks,'PATCH',422);
  const blocked=await fetch(origin+'/admin/api/'+destinations,{method:'PATCH',headers:{...headers,origin:'https://other.invalid'},body:JSON.stringify(edit)});
  assert.equal(blocked.status,403);
  await request('flows/'+draft.flow_id+'/service',{...edit,draftId:newVersion.id,graph:newVersion.graph},'PATCH',410);
  assert.deepEqual(await request(destinations,undefined,'GET'),defaults);
  assert.deepEqual(await request(destinations,edit,'PATCH'),updatedLinks);
  await request(destinations,edit,'PATCH',409);
  for(const id of [draft.id,second.id,newVersion.id]) assert.deepEqual((await request('drafts/'+id,undefined,'GET')).graph.service,updatedLinks);
  assert.deepEqual((await request('generate',cmd)).graph.service,updatedLinks);
  const refreshed=await request('drafts/'+newVersion.id,undefined,'GET');
  assert.equal(refreshed.revision,newVersion.revision);
  const savedVersion=await request('drafts/'+newVersion.id,{revision:newVersion.revision,graph:{...newVersion.graph,title:'更改后台默认后继续编辑'}},'PATCH');
  assert.deepEqual(savedVersion.graph.service,updatedLinks);
  const newArticle=await request('generate',{...cmd,requestKey:'article-after-settings'});
  assert.deepEqual(newArticle.graph.service,updatedLinks);
  assert.equal((await request('flows?q='+encodeURIComponent('文档 B'),undefined,'GET')).items[0].id,second.flow_id);
  await request('settings/glm',{model:'invalid'},'POST',422);
  await request('generate',{...cmd,method:'ai',requestKey:'no-key'},'POST',409);
  await stop();
  // Exercise the original per-port database directory and verify the new server reopens it in place.
  await rename(join(dir,'database'),join(dir,'pg-3002'));
  server=launch();
  headers=await login();
  library=await request('flows?page=2&pageSize=1',undefined,'GET');
  assert.equal(library.total,3);assert.equal(library.items.length,1);
  assert.deepEqual(await request(destinations,undefined,'GET'),updatedLinks);
  // Restart backfills the original as a knowledge article and links historical drafts.
  const migratedDraft=await request('drafts/'+draft.id,undefined,'GET');
  assert.ok(migratedDraft.titleKnowledgeId);
  assert.equal(migratedDraft.graph.title,source.title);
  assert.equal((await request('drafts/'+second.id,undefined,'GET')).graph.title,secondSource.title);
  const playable={...migratedDraft.graph,entry:'check',steps:[{
    id:'check',kind:'stop',actor:'owner',scope:'general',title:'检查',body:'查看指示灯。',actions:[]
  }]};
  const ready=await request('drafts/'+draft.id,{revision:migratedDraft.revision,graph:playable},'PATCH');
  const result=await request('drafts/'+draft.id+'/publish',{revision:ready.revision});
  assert.equal((await request('reviews/'+result.id,undefined,'GET')).canEditPublished,true);
  const [update,repeated]=await Promise.all([1,2].map(()=>request('drafts/'+draft.id+'/edit-published',{})));
  assert.deepEqual(update,repeated);
  const editing=await request('drafts/'+update.id,undefined,'GET');
  assert.equal(editing.editBaseReleaseId,result.releaseId);
  assert.equal(editing.graph.steps[0].title,'检查');
});
