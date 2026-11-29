import assert from 'node:assert/strict';
import {createCipheriv,createHash,randomBytes} from 'node:crypto';
import type {IncomingHttpHeaders} from 'node:http';
import {IncomingMessage,ServerResponse} from 'node:http';
import {Socket} from 'node:net';
import test from 'node:test';
import {readFile} from 'node:fs/promises';
import {handleFeishuReviewCallback} from '../src/feishu-review-callback.ts';
import type {ReviewNotificationConfig} from '../src/admin-review-jobs.ts';
import {migrate} from '../src/db.ts';
import {enqueue} from '../src/jobs.ts';
import {testDb,testService} from './test-db.ts';

test('飞书卡片校验回调并仅接受分配给当前账号的通知，重复点击只决定一次',async t=>{
  const db=await testDb();t.after(()=>db.close());await migrate(db);
  const config:ReviewNotificationConfig={appId:'test-app',tenantKey:'test-org',appSecret:'test-secret',origin:'https://approval.example',verificationToken:'test-vtoken'};
  async function call(config:ReviewNotificationConfig,body:object,headers:IncomingHttpHeaders={},method='POST') {
    const req=new IncomingMessage(new Socket());
    req.method=method;req.headers=headers;req.push(Buffer.from(JSON.stringify(body)));req.push(null);
    const res=new ServerResponse(req);
    let result:any;
    res.end=((data:string)=>{result=JSON.parse(data);return res;}) as typeof res.end;
    await handleFeishuReviewCallback(db,config,req,res);
    return result;
  }
  const hello={type:'url_verification',token:config.verificationToken,challenge:'test-challenge'};
  assert.deepEqual(await call(config,hello),{challenge:'test-challenge'});
  await assert.rejects(call(config,{...hello,token:'wrong'}),{status:403});
  await assert.rejects(call(config,hello,{},'GET'),{status:405});
  await assert.rejects(call({...config,verificationToken:undefined},hello),{status:503});

  await db.query("INSERT INTO auth_members(tenant_key,open_id,roles) VALUES ('test-org','ou_reviewer',ARRAY['reviewer']),('test-org','ou_editor',ARRAY['editor'])");
  await db.query("INSERT INTO flow(id,slug,service_links) VALUES ('flow','test-flow',$1)",[JSON.stringify(testService)]);
  const graph=JSON.parse(await readFile(new URL('../samples/alarm-14.json',import.meta.url),'utf8'));
  graph.service=testService;
  await db.query("INSERT INTO draft(id,flow_id,source_id,owner_id,graph) VALUES ('draft','flow','source','ou_editor',$1)",[JSON.stringify(graph)]);
  async function notification(id:string,revision:number) {
    await db.query(`INSERT INTO review(id,draft_id,flow_id,revision,source_id,graph,reviewers,submitter,expected_epoch,tenant_key)
      VALUES($1,'draft','flow',$2,'source',$3,'["ou_reviewer"]','ou_editor',0,$4)`,[id,revision,JSON.stringify(graph),config.tenantKey]);
    return enqueue(db,'notify',id,{reviewId:id,revision,tenant:'test-org',recipient:'ou_reviewer',title:graph.title,submitter:'ou_editor'});
  }
  const id=await notification('snap',1);
  const header={event_type:'card.action.trigger',app_id:config.appId,tenant_key:config.tenantKey,token:config.verificationToken};
  const event={operator:{open_id:'ou_reviewer',tenant_key:config.tenantKey},action:{tag:'button',value:{notificationId:id,decision:'approved'}}};
  const payload={schema:'2.0',header,event};
  await assert.rejects(call(config,{...payload,header:{...header,token:undefined}}),{status:403});
  await assert.rejects(call(config,{...payload,header:{...header,app_id:'bad'}}),{status:403});
  await assert.rejects(call(config,{...payload,header:{...header,tenant_key:'bad'}}),{status:403});
  assert.equal((await call(config,{...payload,event:{...event,operator:{open_id:'ou_other'}}})).toast.type,'error');
  const encrypted={...config,encryptKey:'test-encryption-key'};
  const packet=(payload:object)=>{
    const iv=randomBytes(16);
    const cipher=createCipheriv('aes-256-cbc',createHash('sha256').update(encrypted.encryptKey).digest(),iv);
    return {encrypt:Buffer.concat([iv,cipher.update(JSON.stringify(payload)),cipher.final()]).toString('base64')};
  };
  assert.deepEqual(await call(encrypted,packet(hello)),{challenge:hello.challenge});
  const body=packet(payload);
  const headersAt=(ts:string)=>({
    'x-lark-request-timestamp':ts,'x-lark-request-nonce':'nonce',
    'x-lark-signature':createHash('sha256').update(ts+'nonce'+encrypted.encryptKey).update(JSON.stringify(body)).digest('hex')
  });
  const headers=headersAt(String(Math.floor(Date.now()/1000)));
  await assert.rejects(call(encrypted,payload),{status:403});
  await assert.rejects(call(encrypted,body),{status:403});
  await assert.rejects(call(encrypted,body,{...headers,'x-lark-signature':'incorrect'}),{status:403});
  await assert.rejects(call(encrypted,body,headersAt('1000000000')),{status:403});
  const first=await call(encrypted,body,headers);
  assert.equal(first.toast.type,'success');
  assert.equal(first.card.data.elements[1].actions.length,1);
  assert.equal((await call(encrypted,body,headers)).toast.type,'success');
  assert.equal((await db.query("SELECT id FROM audit WHERE action='approved' AND resource='snap'")).rows.length,1);
  const rejectId=await notification('next',2);
  const reject={...payload,event:{...event,action:{tag:'button',value:{notificationId:rejectId,decision:'returned'}}}};
  assert.equal((await call(config,reject)).toast.type,'success');
  assert.equal((await db.query("SELECT state FROM review WHERE id='next'")).rows[0].state,'returned');
});
