import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {IncomingMessage,ServerResponse} from 'node:http';
import {Socket} from 'node:net';
import test from 'node:test';
import {handleAdminDraftPreview} from '../src/admin-draft-preview.ts';
import {initializeLibrary} from '../src/admin-library.ts';
import {migrate} from '../src/db.ts';
import {expect} from '../src/errors.ts';
import {configureFlow,createDraft} from '../src/flows.ts';
import {testDb,testService} from './test-db.ts';

test('草稿试读复用车主分支并绑定租户和修订',async t=>{
  const db=await testDb();t.after(()=>db.close());
  await migrate(db);await initializeLibrary(db);
  await db.query(`INSERT INTO auth_members VALUES ('org','admin',ARRAY['admin'],true)`);
  await db.query(`INSERT INTO knowledge_imports(id,created_by,request_key,kind,title,source_key,source_hash,filename,state,blocks)
    VALUES('src','admin','source','text','试读','src','hash','demo.txt','ready','[{"id":"b1","text":"试读样本"}]')`);
  const graph=JSON.parse(await readFile(new URL('../samples/alarm-14.json',import.meta.url),'utf8'));
  graph.language='zh';
  const flow=await configureFlow(db,'admin',{slug:'preview',service:testService},'org');
  const draft=await createDraft(db,'admin',flow.id,{sourceId:'src',graph},'org');
  await db.query(`INSERT INTO local_admin_generations(request_key,request_hash,source_id,method,draft_id,tenant_key)
    VALUES('key','hash','src','manual',$1,'org')`,[draft.id]);
  async function preview(answers:unknown[]=[],revision=draft.revision,tenant='org',csrf=true,role='editor') {
    const req=new IncomingMessage(new Socket());req.method='POST';
    const res=new ServerResponse(req);let result:any;
    res.end=((output:string)=>{result=JSON.parse(output);return res;}) as typeof res.end;
    await handleAdminDraftPreview(db,{authorize:async(_req,roles,write)=>{
      expect(roles.includes(role)&&write&&csrf,403,'无权试读');return {id:'admin',tenant,roles:[role],csrf:'csrf'};
    }},req,res,'/admin/api/drafts/'+draft.id+'/preview',async()=>({answers,revision}));
    return result;
  }
  const first=await preview();assert.equal(first.stepId,graph.entry);
  const choice=first.actions.find((a:any)=>a.id==='switch-no');
  assert.ok(choice);const next=await preview([{stepId:first.stepId,actionId:choice.id}]);
  assert.equal(next.stepId,'credential');assert.equal((await preview()).stepId,first.stepId);
  await assert.rejects(preview([],draft.revision+1),{status:409});
  await assert.rejects(preview([],draft.revision,'other'),{status:404});
  await assert.rejects(preview([],draft.revision,'org',false),{status:403});
  await assert.rejects(preview([],draft.revision,'org',true,'reviewer'),{status:403});
  await db.query("UPDATE local_admin_generations SET tenant_key='local_authoring' WHERE draft_id=$1",[draft.id]);
  await db.query("INSERT INTO admin_workspace_identity(tenant_key,app_id) VALUES('org','test-app')");
  assert.equal((await preview()).stepId,graph.entry,'首次组织绑定后，历史本地草稿仍可预览');
  await assert.rejects(preview([],draft.revision,'other'),{status:404});
});
