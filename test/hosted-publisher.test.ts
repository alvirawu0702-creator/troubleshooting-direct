import assert from 'node:assert/strict';
import {createPublicKey,sign,verify} from 'node:crypto';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {openAdminSettings} from '../src/admin-settings.ts';
import {initializeHostedPublisher,type Publisher} from '../src/field-guide-publisher.ts';

test('托管工作台保存唯一的站点签名身份，重启沿用原公钥',async t=>{
  const directory=await mkdtemp(join(tmpdir(),'hosted-publisher-'));
  t.after(()=>rm(directory,{recursive:true,force:true}));
  const settings=openAdminSettings(directory);
  const origin='https://guide.example.org';
  assert.equal(initializeHostedPublisher(settings,undefined),undefined);
  for(const value of ['http://guide.example.org',origin+'/path','https://user@guide.example.org'])
    assert.throws(()=>initializeHostedPublisher(settings,value),/HTTPS/);
  assert.equal(settings.readSecret('field-guide-publisher'),undefined);
  const pairing=initializeHostedPublisher(settings,origin+'/')!;
  assert.deepEqual(Object.keys(pairing).sort(),['origin','publicKey']);
  assert.equal(pairing.origin,origin);
  const key=createPublicKey(pairing.publicKey);
  assert.equal(key.asymmetricKeyType,'ed25519');
  const message=Buffer.from('isolated pairing challenge');
  const signature=sign(null,message,settings.readSecret<Publisher>('field-guide-publisher')!.privateKey);
  assert.ok(verify(null,message,key,signature));
  const restarted=openAdminSettings(directory);
  assert.equal(initializeHostedPublisher(restarted,'https://different.example.org'),undefined);
  assert.deepEqual(initializeHostedPublisher(restarted,origin),pairing);
});
