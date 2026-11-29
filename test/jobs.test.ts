import assert from 'node:assert/strict';
import test from 'node:test';
import { migrate } from '../src/db.ts';
import { enqueue, runOne, retryJob } from '../src/jobs.ts';
import { testDb } from './test-db.ts';

test('并发领取、过期租约回收、失败重试及任务键去重',async t=>{
  const db=await testDb();
  t.after(()=>db.close());
  await migrate(db);
  const id=await enqueue(db,'test','source-1',{});
  assert.equal(await enqueue(db,'test','source-1',{}),id);
  let calls=0;
  const run=()=>runOne(db,async()=>{calls++;return {ok:true};});
  const picked=await Promise.all([run(),run()]);
  assert.equal(picked.filter(Boolean).length,1);
  assert.equal(calls,1);
  const lost=await enqueue(db,'test','source-2',{});
  await db.query("UPDATE job SET state='running',lease_until=now()-interval '1 second',token='lost' WHERE id=$1",[lost]);
  await runOne(db,async()=>{throw Object.assign(new Error('bad input'),{status:422});});
  assert.equal((await db.query('SELECT state FROM job WHERE id=$1',[lost])).rows[0].state,'failed');
  await assert.rejects(retryJob(db,lost,'admin','org'),{status:403});
  assert.equal((await db.query('SELECT state FROM job WHERE id=$1',[lost])).rows[0].state,'failed');
  await db.query("INSERT INTO auth_members VALUES ('org','admin',ARRAY['admin'],true)");
  await retryJob(db,lost,'admin','org');
  assert.equal(await run(),true);
  const done=(await db.query('SELECT result,state FROM job WHERE id=$1',[lost])).rows[0];
  assert.deepEqual(done,{result:{ok:true},state:'done'});
});
