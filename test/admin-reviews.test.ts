import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { IncomingMessage, ServerResponse } from 'node:http';
import { Socket } from 'node:net';
import test from 'node:test';
import { handleAdminReviews } from '../src/admin-reviews.ts';
import {initializeKnowledge} from '../src/admin-knowledge.ts';
import {publishStatus} from '../src/field-guide-publisher.ts';
import { migrate } from '../src/db.ts';
import { expect } from '../src/errors.ts';
import { configureFlow, createDraft,publish,readable } from '../src/flows.ts';
import { testDb,testService } from './test-db.ts';
import {storeObject} from '../src/media.ts';

test('后台审核路由使用已验证的飞书身份、冻结的版本和审核单范围内的通知', async t => {
  const db = await testDb();
  t.after(() => db.close());
  await migrate(db);
  const members:Record<string,string[]> = {owner:['admin'], editor:['editor'], assigned:['reviewer'], other:['reviewer']};
  for (const [id,roles] of Object.entries(members)) {
    await db.query('INSERT INTO auth_members(tenant_key,open_id,roles) VALUES($1,$2,$3)', ['org',id,roles]);
  }
  const sourceText='Check the display and contact support if the issue persists.';
  const objectDir=await mkdtemp(join(tmpdir(),'release-review-test-'));
  const oldDirectory=process.env.OBJECT_DIR,oldBucket=process.env.S3_BUCKET;
  process.env.OBJECT_DIR=objectDir;
  delete process.env.S3_BUCKET;
  t.after(async()=>{
    if(oldDirectory===undefined)delete process.env.OBJECT_DIR;else process.env.OBJECT_DIR=oldDirectory;
    if(oldBucket!==undefined)process.env.S3_BUCKET=oldBucket;
    assert.equal(dirname(objectDir),tmpdir());
    await rm(objectDir,{recursive:true,force:true});
  });
  const original=await storeObject('source',Buffer.from(sourceText));
  await db.query(`INSERT INTO knowledge_imports(id,created_by,request_key,kind,title,source_key,source_hash,filename,state,blocks)
    VALUES('source','editor','key','text','测试原文',$2,$3,'test.txt','ready',$1)`,
    [JSON.stringify([{id:'b1',text:sourceText}]),original.key,original.hash]);
  const graph = JSON.parse(await readFile(new URL('../samples/alarm-14.json',import.meta.url),'utf8'));
  graph.service=testService;
  graph.gaps=['由审批人判断'];
  delete graph.steps[0].evidence;
  const flow = await configureFlow(db, 'owner', {slug:'admin-review',service:graph.service}, 'org');
  const draft = await createDraft(db, 'editor', flow.id, {sourceId:'source',graph}, 'org');
  // Simulate a historical untagged draft. Preview and publication infer from the original document.
  await db.query("UPDATE draft SET graph=graph-'language' WHERE id=$1",[draft.id]);
  let mode:'local'|'feishu' = 'local';
  let origin = 'http://127.0.0.1:3002';
  const identity = {
    settings:() => ({mode,origin,appId:'app',tenantKey:'org',redirectUri:origin+'/admin/auth/callback',
      configured:mode === 'feishu',hasAppSecret:true,managedBy:'local',missing:[]}),
    authorize:async (req:IncomingMessage, roles:string[], write:boolean) => {
      const id = String(req.headers['actor']);
      expect(!write || req.headers['x-csrf-token'] === 'csrf', 403, 'csrf');
      expect(!roles.length || roles.some(role => members[id].includes(role)), 403, 'role');
      return {id,roles:members[id],csrf:'csrf',tenant:'org'};
    }
  };
  async function call(method:string, path:string, actor:string, body = {}, csrf = 'csrf') {
    const req = new IncomingMessage(new Socket());
    req.method = method;
    req.headers = {actor,'x-csrf-token':csrf};
    const res = new ServerResponse(req);
    let result:any;
    res.end = ((data:string|Buffer) => { result = Buffer.isBuffer(data)?data:JSON.parse(data); return res; }) as typeof res.end;
    const handled = await handleAdminReviews(db, identity, req, res, '/admin/api' + path, async () => body);
    assert.ok(handled);
    return result;
  }
  const submitPath = '/drafts/' + draft.id + '/reviews';
  const submitBody = {revision:draft.revision,reviewers:['other']}; // The server ignores forged assignments.
  await assert.rejects(call('POST', submitPath, 'editor', submitBody), {status:409});
  const directFlow=await configureFlow(db,'owner',{slug:'direct-publish',service:graph.service},'org');
  const directDraft=await createDraft(db,'editor',directFlow.id,{sourceId:'source',graph},'org');
  const publishPath='/drafts/'+directDraft.id+'/publish';
  const revision={revision:directDraft.revision};
  await assert.rejects(call('POST',publishPath,'assigned',revision),{status:403});
  await assert.rejects(call('POST',publishPath,'editor',revision,''),{status:403});
  await assert.rejects(call('POST',publishPath,'editor',{revision:99}),{status:409});
  await db.query('UPDATE flow SET disabled=true WHERE id=$1',[directFlow.id]);
  await assert.rejects(call('POST',publishPath,'editor',revision),{status:409});
  assert.equal((await db.query('SELECT state FROM draft WHERE id=$1',[directDraft.id])).rows[0].state,'editing');
  await db.query('UPDATE flow SET disabled=false WHERE id=$1',[directFlow.id]);
  const [direct,retried]=await Promise.all([call('POST',publishPath,'editor',revision),call('POST',publishPath,'editor',revision)]);
  assert.deepEqual(direct,retried);
  assert.equal((await readable(db,direct.releaseId)).graph.title,graph.title);
  assert.equal(direct.state,'published');
  const frozen=await call('GET','/reviews/'+direct.id,'editor');
  assert.equal(frozen.publicationMode,'direct');
  assert.deepEqual(frozen.reviewers,[]);
  assert.equal(frozen.canDecide,false);
  assert.equal(frozen.decided_by,null);
  assert.deepEqual(frozen.notifications,[]);
  const directSnapshot='/reviews/'+direct.id;
  assert.equal((await call('POST',directSnapshot+'/preview','editor',{answers:[]})).stepId,graph.entry);
  assert.equal((await call('GET',directSnapshot+'/original','editor')).toString(),sourceText);
  await assert.rejects(call('GET',directSnapshot+'/original','other'),{status:403});
  const event=await db.query("SELECT actor,info FROM audit WHERE action='publish' AND resource=$1",[direct.releaseId]);
  assert.equal(event.rows.length,1);
  assert.equal(event.rows[0].actor,'editor');
  assert.equal(event.rows[0].info.publicationMode,'direct');
  assert.equal((await db.query("SELECT id FROM job WHERE payload->>'reviewId'=$1",[direct.id])).rows.length,0);
  mode = 'feishu';
  await assert.rejects(call('POST', submitPath, 'editor', submitBody), {status:409});
  await db.query('INSERT INTO admin_approval_settings VALUES($1,$2,$3,1)',
    ['org','all',JSON.stringify([{id:'owner',name:'王明'},{id:'assigned',name:'张三'}])]);
  await assert.rejects(call('POST','/drafts/'+directDraft.id+'/reviews','editor',revision),{status:409});
  const competing=await createDraft(db,'editor',directFlow.id,{sourceId:'source',graph},'org');
  const competingResults=await Promise.allSettled(['publish','reviews'].map(action=>
    call('POST','/drafts/'+competing.id+'/'+action,'editor',{revision:competing.revision})));
  assert.equal(competingResults.filter(r=>r.status==='fulfilled').length,1);
  assert.equal(competingResults.find(r=>r.status==='rejected')?.reason.status,409);
  assert.equal((await db.query('SELECT id FROM review WHERE draft_id=$1',[competing.id])).rows.length,1);
  const selfDraft = await createDraft(db, 'owner', flow.id, {sourceId:'source',graph}, 'org');
  const selfReview = await call('POST', '/drafts/' + selfDraft.id + '/reviews', 'owner',
    {revision:selfDraft.revision,reviewers:['owner']});
  const selfPath='/reviews/'+selfReview.id;
  const approval={decision:'approved',revision:selfReview.revision};
  const parallelDraft=await createDraft(db,'owner',flow.id,{sourceId:'source',graph},'org');
  const parallel=await call('POST','/drafts/'+parallelDraft.id+'/reviews','owner',{revision:parallelDraft.revision});
  const parallelPath='/reviews/'+parallel.id;
  await call('POST',parallelPath+'/decisions','owner',approval);
  assert.equal((await call('GET',selfPath,'owner')).canDecide,true);
  await db.query('UPDATE admin_approval_settings SET mode=$1,reviewers=$2,version=2 WHERE tenant_key=$3',
    ['any',JSON.stringify([{id:'assigned',name:'张三'}]),'org']);
  const firstApproval={...approval,reason:'已核对安全提醒'};
  await assert.rejects(call('POST',selfPath+'/decisions','owner',{...approval,reason:'a'.repeat(4001)}),{status:422});
  const first=await call('POST',selfPath+'/decisions','owner',firstApproval);
  assert.equal(first.state,'pending');
  assert.deepEqual(first.votes,{owner:'approved'});
  assert.deepEqual(first.voteReasons,{owner:firstApproval.reason});
  assert.deepEqual((await call('POST',selfPath+'/decisions','owner',firstApproval)).voteReasons,first.voteReasons);
  await assert.rejects(call('POST',selfPath+'/decisions','owner',{...approval,reason:'另一条意见'}),{status:409});
  assert.deepEqual((await call('POST',selfPath+'/decisions','owner',approval)).votes,first.votes);
  assert.equal((await call('GET',selfPath,'owner')).canDecide,false);
  assert.deepEqual((await call('GET',selfPath,'assigned')).reviewerNames,{owner:'王明',assigned:'张三'});
  const finalApproval={...approval,reason:'已确认工单入口'};
  assert.equal((await call('POST',selfPath+'/decisions','assigned',finalApproval)).state,'published');
  assert.equal((await db.query("SELECT id FROM job WHERE kind='publish' AND dedup=$1",[selfReview.id])).rows.length,0);
  await assert.rejects(call('POST',parallelPath+'/decisions','assigned',approval),{status:409});
  const stale=await call('GET',parallelPath,'assigned');
  assert.equal(stale.state,'pending');
  assert.deepEqual(stale.votes,{owner:'approved'});
  assert.equal(stale.canDecide,true);
  assert.equal((await call('POST',parallelPath+'/decisions','assigned',{...approval,decision:'returned',reason:'以最新版本重新送审'})).state,'returned');
  const release=await publish(db,selfReview.id);
  assert.equal((await readable(db,release.id)).graph.language,'en');
  const published=await call('GET',selfPath,'owner');
  assert.equal(published.releaseId,release.id);
  assert.equal(published.flowSlug,'admin-review');
  assert.equal(published.disabled,false);
  assert.deepEqual(published.votes,{owner:'approved',assigned:'approved'});
  assert.deepEqual(published.voteReasons,{owner:firstApproval.reason,assigned:finalApproval.reason});
  assert.equal(published.reason,finalApproval.reason);
  assert.equal((await readable(db,release.id)).graph.steps[0].evidence,undefined);
  const statusPath=selfPath+'/status';
  await assert.rejects(call('GET',statusPath,'other'),{status:403});
  assert.deepEqual(await call('GET',statusPath,'owner'),{state:'published',siteState:'unconfigured'});
  Object.assign(publishStatus,{state:'connected',siteOrigin:'https://guides.invalid',syncedThrough:0});
  assert.equal((await call('GET',statusPath,'owner')).siteState,'syncing');
  const {rows:[publishedAudit]}=await db.query("SELECT id FROM audit WHERE resource=$1 AND action='publish'",[release.id]);
  publishStatus.syncedThrough=Number(publishedAudit.id);
  assert.deepEqual(await call('GET',statusPath,'owner'),{state:'published',siteState:'visible',siteOrigin:'https://guides.invalid'});
  delete publishStatus.siteOrigin;
  assert.deepEqual(await call('GET',statusPath,'owner'),{state:'published',siteState:'visible'},
    '本地站点完成同步时应显示真实状态，同时省略分享地址');
  publishStatus.state='retrying';
  assert.equal((await call('GET',statusPath,'owner')).siteState,'retrying');
  delete publishStatus.syncedThrough; delete publishStatus.siteOrigin; publishStatus.state='unconfigured';
  origin = 'https://workbench.company.cn';
  assert.deepEqual(await call('GET','/reviewers','editor'), [{id:'assigned'},{id:'other'},{id:'owner'}]);
  await assert.rejects(call('POST', submitPath, 'editor', submitBody, ''), {status:403});
  const review = await call('POST', submitPath, 'editor', submitBody);
  await assert.rejects(call('POST','/drafts/'+draft.id+'/publish','editor',submitBody),{status:409});
  assert.equal((await call('POST',submitPath,'editor',submitBody)).id,review.id);
  const prefix = '/reviews/' + review.id;
  const snapshot = await call('GET',prefix,'assigned');
  assert.equal(snapshot.canDecide,true);
  assert.equal(snapshot.canCancel,false);
  assert.equal(snapshot.graph.title,graph.title);
  assert.equal(snapshot.sourceBlocks[0].text,sourceText);
  assert.equal(snapshot.graph.language,undefined);
  assert.equal(snapshot.notifications[0].recipient,'assigned');
  assert.equal((await call('GET','/reviews','assigned'))[0].id,review.id);
  assert.deepEqual(await call('GET','/reviews','other'),[]);
  await assert.rejects(call('GET',prefix + '/original','other'), {status:403});
  await assert.rejects(call('GET',prefix + '/media/unknown','assigned'), {status:404});
  assert.equal((await call('POST',prefix + '/preview','assigned',{answers:[]})).stepId,graph.entry);
  const stopped=await call('POST',prefix+'/preview','assigned',{answers:[{stepId:graph.entry,actionId:'switch-unknown'}]});
  assert.deepEqual(stopped.actions.map((a:{label:string})=>a.label),['Submit a service ticket','Find a service center']);
  const job = snapshot.notifications[0].id;
  await db.query("UPDATE job SET state='failed' WHERE id=$1", [job]);
  assert.equal((await call('GET',prefix,'owner')).notifications[0].canRetry,true);
  await assert.rejects(call('POST',prefix + '/notifications/' + job + '/retry','assigned'),{status:403});
  await assert.rejects(call('POST','/reviews/' + draft.id + '/notifications/' + job + '/retry','owner'),{status:404});
  assert.equal((await call('POST',prefix + '/notifications/' + job + '/retry','owner')).state,'queued');
  await initializeKnowledge(db);
  assert.equal((await call('GET',prefix,'assigned')).graph.title,'测试原文');
  assert.equal((await call('GET',prefix+'/status','assigned')).title,'测试原文');
  assert.equal((await call('GET','/reviews','assigned')).find((r:any)=>r.id===review.id).title,'测试原文');
  assert.equal((await db.query("SELECT graph->>'title' AS title FROM review WHERE id=$1",[review.id])).rows[0].title,graph.title);
  await assert.rejects(call('POST',prefix + '/decisions','other',{decision:'approved',revision:review.revision}), {status:403});
  await assert.rejects(call('POST',prefix + '/cancel','editor',{revision:review.revision,reason:'取消'}), {status:403});
  const decision = await call('POST',prefix + '/decisions','assigned',
    {decision:'returned',revision:review.revision,reason:'请补充说明',comments:[{stepId:graph.entry,text:'核对原文'}]});
  assert.equal(decision.state,'returned');
  const afterReturn = await call('GET',prefix,'editor');
  assert.equal(afterReturn.canDecide,false);
  assert.equal(afterReturn.reason,'请补充说明');
  assert.deepEqual(afterReturn.voteReasons,{assigned:'请补充说明'});
  assert.equal(afterReturn.notifications.some((notice:any) => notice.returned && notice.recipient === 'editor'),true);
});
