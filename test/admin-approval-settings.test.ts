import test from 'node:test';
import assert from 'node:assert/strict';
import {testDb} from './test-db.ts';
import {migrate} from '../src/db.ts';
import {readApprovalSettings,rememberApprovalCandidates,saveApprovalSettings} from '../src/admin-approval-settings.ts';

test('组织搜索结果绑定企业与管理员，保存后新成员可审核，冲突和停用成员回滚',async t=>{
  const db=await testDb();
  t.after(()=>db.close());
  await migrate(db);
  const admin={id:'ou_a',tenant:'org-A'},other={id:'ou_b',tenant:'org-A'},foreign={id:'ou_a',tenant:'org-B'};
  for(const actor of [admin,other,foreign]) {
    await db.query("INSERT INTO auth_members(tenant_key,open_id,roles) VALUES($1,$2,ARRAY['admin'])",[actor.tenant,actor.id]);
  }
  const person={id:'ou_new',name:'陈晓'};
  await rememberApprovalCandidates(db,admin,[person]);
  const save={mode:'any',expectedVersion:0,reviewers:[person.id]};
  await assert.rejects(saveApprovalSettings(db,foreign,save),{status:422});
  await assert.rejects(saveApprovalSettings(db,other,save),{status:422});
  assert.deepEqual(await saveApprovalSettings(db,admin,save),{mode:'any',reviewers:[person],version:1});
  const {rows:[member]}=await db.query('SELECT roles FROM auth_members WHERE tenant_key=$1 AND open_id=$2',[admin.tenant,person.id]);
  assert.deepEqual(member.roles,['member','reviewer']);
  assert.deepEqual(await readApprovalSettings(db,foreign.tenant),{mode:'any',reviewers:[],version:0});
  await assert.rejects(saveApprovalSettings(db,admin,save),{status:409});
  const update={mode:'all',expectedVersion:1,reviewers:[person.id]};
  assert.deepEqual(await saveApprovalSettings(db,other,update),{mode:'all',reviewers:[person],version:2});
  const disabled={id:'ou_disabled',name:'已停用的成员'};
  await db.query('INSERT INTO auth_members(tenant_key,open_id,active) VALUES($1,$2,false)',[admin.tenant,disabled.id]);
  await rememberApprovalCandidates(db,admin,[disabled]);
  await assert.rejects(saveApprovalSettings(db,admin,{...update,expectedVersion:2,reviewers:[person.id,disabled.id]}),{status:422});
  assert.deepEqual(await readApprovalSettings(db,admin.tenant),{mode:'all',reviewers:[person],version:2});
  await assert.rejects(saveApprovalSettings(db,{id:person.id,tenant:admin.tenant},{...update,expectedVersion:2}),{status:403});
});
