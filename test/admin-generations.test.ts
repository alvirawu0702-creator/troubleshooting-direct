import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {createServer,type AddressInfo} from 'node:net';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {setTimeout as delay} from 'node:timers/promises';
import {fileURLToPath} from 'node:url';
import {bootstrapLogin,preparePasswordWorkspace} from './test-db.ts';

test('slow GLM generation is observable, idempotent and never resubmitted after a restart', {timeout:45000}, async t=>{
  const portProbe=createServer();
  await new Promise<void>(done=>portProbe.listen(0,'127.0.0.1',done));
  const origin='http://127.0.0.1:'+(portProbe.address() as AddressInfo).port;
  await new Promise<void>((done,fail)=>portProbe.close(error=>error?fail(error):done()));
  const directory=await mkdtemp(join(tmpdir(),'admin-generations-'));
  await preparePasswordWorkspace(directory);
  const callsPath=join(directory,'fixture-calls');
  const mock=`
    import {appendFile} from 'node:fs/promises';
    globalThis.fetch=async url=>{
      if(String(url)!=='https://open.bigmodel.cn/api/paas/v4/chat/completions')throw Error('Unexpected fixture request');
      await appendFile(process.env.FIXTURE_CALL_LOG,'called\\n');
      return new Promise(()=>{});
    };`;
  const launch=()=>spawn(process.execPath,['--import','data:text/javascript,'+encodeURIComponent(mock),'src/local-admin.ts'],{
    cwd:fileURLToPath(new URL('../',import.meta.url)),windowsHide:true,stdio:'ignore',
    env:{...process.env,NODE_ENV:'test',ADMIN_PORT:new URL(origin).port,LOCAL_ADMIN_DATA_DIR:directory,
      FIXTURE_CALL_LOG:callsPath,DATABASE_URL:'',LOCAL_ADMIN_DB_NAME:'',S3_BUCKET:'',FEISHU_APP_ID:'',
      FEISHU_APP_SECRET:'',FEISHU_TENANT_KEY:'',FEISHU_ADMIN_OPEN_ID:'',APP_ORIGIN:''}
  });
  let server=launch();
  const terminate=async()=>{
    if(server.exitCode!==null || server.signalCode)return;
    const closed=new Promise(done=>server.once('close',done));
    server.kill('SIGKILL');
    await closed;
  };
  t.after(async()=>{await terminate();await rm(directory,{recursive:true,force:true,maxRetries:5,retryDelay:150});});
  const endpoint=origin+'/admin/api/';
  async function login(){
    for(let i=0;i<140;i++){
      assert.equal(server.exitCode,null,'fixture server exited');
      const response=await fetch(endpoint+'session').catch(()=>null);
      if(response?.ok){
        const signed=await fetch(endpoint+'auth/password',{method:'POST',headers:{origin,'content-type':'application/json'},body:JSON.stringify(bootstrapLogin)});
        assert.equal(signed.status,200);
        const cookie=signed.headers.getSetCookie()[0].split(';')[0];
        const {csrf,mode}=await (await fetch(endpoint+'session',{headers:{cookie}})).json();
        assert.equal(mode,'local');
        return {origin,cookie,'content-type':'application/json','x-csrf-token':csrf as string};
      }
      await delay(100);
    }
    throw new Error('fixture server did not start');
  }
  let headers=await login();
  async function request(path:string,expected:number,body?:Record<string,unknown>){
    const res=await fetch(endpoint+path,{headers,method:body?'POST':'GET',body:body&&JSON.stringify(body),signal:AbortSignal.timeout(3500)});
    const data=await res.json();
    assert.equal(res.status,expected,JSON.stringify(data));
    return data;
  }
  const model=await request('settings/glm',200,{apiKey:'disposable-validation-fixture'});
  const source=await request('imports',200,{kind:'text',title:'测试',content:'检查模拟记录。',requestKey:'hold-source'});
  const payload={sourceId:source.id,requestKey:'hold-generation',configId:model.configId,method:'ai'};
  assert.equal((await request('generations',202,payload)).state,'running');
  for(let i=0;i<80 && !await readFile(callsPath,'utf8').catch(()=>'');i++)await delay(40);
  assert.equal(await readFile(callsPath,'utf8'),'called\n');
  assert.equal((await request('generations/'+payload.requestKey,200)).state,'running');
  await request('flows',200);
  assert.equal((await request('generations',202,payload)).state,'running');
  const secondTab={...payload,requestKey:'another-tab'};
  assert.equal((await request('generations',202,secondTab)).requestKey,payload.requestKey);
  assert.equal((await request('generations/'+secondTab.requestKey,200)).state,'running');
  await request('generations',409,{...secondTab,method:'local'});
  assert.equal(await readFile(callsPath,'utf8'),'called\n');
  await terminate();
  server=launch();headers=await login();
  const interrupted=await request('generations/'+payload.requestKey,200);
  assert.equal(interrupted.state,'failed');
  assert.equal(interrupted.sourceId,source.id);
  assert.ok(interrupted.error);
  assert.equal((await request('generations/'+secondTab.requestKey,200)).state,'failed');
  assert.equal((await request('generations',202,payload)).state,'failed');
  assert.equal(await readFile(callsPath,'utf8'),'called\n');
});
