import assert from 'node:assert/strict';
import test from 'node:test';
import {adminReviewHandler,canDeliverReview,canShareReviewOrigin} from '../src/admin-review-jobs.ts';
import {initializeKnowledge} from '../src/admin-knowledge.ts';
import {enqueue,retryJob,runOne} from '../src/jobs.ts';
import {migrate} from '../src/db.ts';
import {testDb} from './test-db.ts';

test('同事审核链接须使用团队能访问的 HTTPS 地址',()=>{
  for (const origin of ['http://127.0.0.1:3002','https://127.1.2.3','https://localhost','https://test.localhost',
    'https://[::1]','https://[::ffff:7f00:1]','https://0.0.0.0','https://user@admin.example','https://admin.example/path']) {
    assert.equal(canShareReviewOrigin(origin),false,origin);
  }
  assert.ok(canShareReviewOrigin('https://review.corp.example'));
  assert.ok(canShareReviewOrigin('https://10.1.2.3:8443'));
  assert.ok(canDeliverReview('http://127.0.0.1:3002','ou_self',['ou_self']));
  for(const origin of ['https://127.0.0.1','http://localhost:3002','http://127.0.0.2','http://127.0.0.1:3002/path','http://anywhere.example']) {
    assert.equal(canDeliverReview(origin,'ou_self',['ou_self']),false,origin);
  }
  assert.equal(canDeliverReview('http://127.0.0.1:3002','ou_self',['ou_self','ou_other']),false);
  assert.equal(canDeliverReview('http://127.0.0.1:3002','ou_self',[]),false);
});

test('本机审核通知仅领取审核任务，按接收人授权发送，重试复用 UUID 并记录投递状态',async t=>{
  const db=await testDb();t.after(()=>db.close());
  await migrate(db);
  await db.query("INSERT INTO auth_members VALUES ('org','ou_reviewer',ARRAY['reviewer'],true),('org','ou_editor',ARRAY['editor','admin'],true)");
  await db.query("INSERT INTO flow(id,slug,service_links) VALUES ('flow','sample','{}')");
  await db.query("INSERT INTO draft(id,flow_id,source_id,owner_id,graph) VALUES ('draft','flow','original','ou_editor','{}')");
  await db.query(`INSERT INTO review(id,draft_id,flow_id,revision,source_id,graph,reviewers,submitter,expected_epoch)
    VALUES('review','draft','flow',1,'original','{}','["ou_reviewer"]','ou_editor',0)`);
  const intake=await enqueue(db,'model','untouched',{});
  const payload={tenant:'org',recipient:'ou_reviewer',revision:1,title:'故障样例',reviewId:'review',submitter:'ou_editor'};
  const id=await enqueue(db,'notify','review/ou_reviewer',payload);
  const cfg={appId:'cli_fixture',appSecret:'sample-secret',tenantKey:'org',origin:'https://review.corp.example',verificationToken:'fixture-token'};
  const uuids:string[]=[];
  let failure=true;
  const transport:typeof fetch=async(url,init)=>{
    assert.equal(init?.redirect,'error');
    const body=JSON.parse(String(init?.body));
    if(String(url)==='https://open.feishu.cn/open-apis/auth/v3/tenant_access_token/internal') {
      assert.deepEqual(body,{app_id:cfg.appId,app_secret:cfg.appSecret});
      return Response.json({code:0,tenant_access_token:'fake-token'});
    }
    assert.equal(String(url),'https://open.feishu.cn/open-apis/im/v1/messages?receive_id_type=open_id');
    assert.equal(new Headers(init?.headers).get('authorization'),'Bearer fake-token');
    assert.equal(body.receive_id,'ou_reviewer');
    assert.equal(body.msg_type,'interactive');
    const card=JSON.parse(body.content);
    assert.match(card.elements[0].text.content,/故障样例/);
    const [preview,reject,approve]=card.elements[1].actions;
    assert.equal(preview.url,'https://review.corp.example/admin/auth/login?review=review');
    assert.deepEqual(reject.value,{notificationId:id,decision:'returned'});
    assert.deepEqual(approve.value,{notificationId:id,decision:'approved'});
    uuids.push(body.uuid);
    if (failure) return Response.json({code:230013,msg:'do not persist provider details'});
    return Response.json({code:0,data:{message_id:'om_fixture'}});
  };
  const handler=adminReviewHandler(db,()=>cfg,{cli:'',transport});
  const run=()=>runOne(db,handler,['notify','publish']);
  await run();
  const row=async(jobId:string)=>(await db.query('SELECT state,attempts,result,last_error FROM job WHERE id=$1',[jobId])).rows[0];
  assert.equal((await row(id)).state,'failed');
  assert.equal((await row(id)).last_error,'feishu_230013');
  assert.equal((await row(intake)).attempts,0);
  failure=false;
  await retryJob(db,id,'ou_editor','org');
  await run();
  assert.deepEqual(uuids,[id,id]);
  assert.deepEqual((await row(id)).result,{delivered:true});
  const audit=await db.query("SELECT info FROM audit WHERE action='review-notification' AND resource='review' ORDER BY id");
  assert.deepEqual(audit.rows.map(x=>x.info.state),['failed','done']);
  assert.ok(!JSON.stringify(audit.rows).includes('provider details'));
  await db.query("UPDATE auth_members SET active=false WHERE open_id='ou_reviewer'");
  const revoked=await enqueue(db,'notify','stale',payload);
  await run();
  assert.deepEqual((await row(revoked)).result,{delivered:false,reason:'review_or_recipient_inactive'});
  assert.equal(uuids.length,2);
  assert.equal(await run(),false);

  // The administrator switches an existing team installation back to loopback.
  // A return to its submitter is still a team review and cannot receive a loopback link.
  cfg.origin='http://127.0.0.1:3002';
  await db.query("UPDATE review SET state='returned' WHERE id='review'");
  const teamReturn=await enqueue(db,'notify','team-return',{...payload,returned:true,recipient:'ou_editor'});
  await run();
  assert.equal((await row(teamReturn)).last_error,'feishu_config');
  assert.equal(uuids.length,2);

  await db.query(`INSERT INTO review(id,draft_id,flow_id,revision,source_id,graph,reviewers,submitter,expected_epoch)
    VALUES('self-review','draft','flow',2,'original','{}','["ou_editor"]','ou_editor',0)`);
  const selfPayload={...payload,reviewId:'self-review',revision:2,recipient:'ou_editor'};
  const received:string[]=[];
  const selfHandler=adminReviewHandler(db,()=>({...cfg,verificationToken:undefined}),{cli:'',transport:async(url,init)=>{
    if (String(url).includes('tenant_access_token')) return Response.json({code:0,tenant_access_token:'fake-token'});
    const body=JSON.parse(String(init?.body));
    assert.equal(body.receive_id,'ou_editor');
    const content=JSON.parse(body.content);
    const previewUrl='http://127.0.0.1:3002/admin/auth/login?review=self-review';
    if (body.msg_type==='interactive') {
      assert.equal(content.elements[1].actions.length,1);
      assert.equal(content.elements[1].actions[0].url,previewUrl);
      assert.match(content.elements[0].text.content,/运行自助排障平台的电脑/);
      assert.ok(content.elements[0].text.content.includes('已更新的知识名称'));
    } else {
      assert.equal(body.msg_type,'text');
      assert.ok(content.text.endsWith(previewUrl));
      assert.ok(content.text.includes('已更新的知识名称'));
    }
    received.push(body.uuid);
    return Response.json({code:0,data:{message_id:'om_fixture'}});
  }});
  const self=await enqueue(db,'notify','self-review/ou_editor',selfPayload);
  await db.query(`INSERT INTO knowledge_imports(id,created_by,request_key,kind,title,source_key,source_hash,filename,state,blocks)
    VALUES('original','ou_editor','source-key','text','已更新的知识名称','test','hash','source.txt','ready','[]')`);
  await initializeKnowledge(db);
  await runOne(db,selfHandler,['notify']);
  assert.deepEqual((await row(self)).result,{delivered:true});
  await db.query("UPDATE review SET state='returned' WHERE id='self-review'");
  const selfReturn=await enqueue(db,'notify','self-review/return',{...selfPayload,returned:true});
  await runOne(db,selfHandler,['notify']);
  assert.deepEqual(received,[self,selfReturn]);
});
