import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {randomBytes} from 'node:crypto';
import {once} from 'node:events';
import {createServer,type AddressInfo} from 'node:net';
import test from 'node:test';
import {setTimeout as pause} from 'node:timers/promises';
import {fileURLToPath} from 'node:url';

test('素材服务允许健康检查并继续验证每个下载请求的令牌', {timeout:20000}, async t=>{
  const probe=createServer();
  probe.listen(0,'127.0.0.1');
  await once(probe,'listening');
  const port=(probe.address() as AddressInfo).port;
  await new Promise<void>((resolve,reject)=>probe.close(e=>e?reject(e):resolve()));
  const origin='http://127.0.0.1:'+port, token=randomBytes(32).toString('hex');
  const worker=spawn(process.execPath,['src/media-fetcher.ts'],{
    cwd:fileURLToPath(new URL('../',import.meta.url)),windowsHide:true,stdio:'ignore',
    env:{...process.env,NODE_ENV:'production',PORT:String(port),MEDIA_FETCHER_PORT:'',
      MEDIA_FETCHER_HOST:'127.0.0.1',MEDIA_FETCHER_TOKEN:token}
  });
  const stopped=once(worker,'close');
  t.after(async()=>{worker.kill();await stopped;});
  let ready:Response|undefined;
  for(let retry=0;retry<80;retry++) {
    assert.equal(worker.exitCode,null,'素材服务启动失败');
    ready=await fetch(origin+'/healthz').catch(()=>undefined);
    if(ready)break;
    await pause(100);
  }
  assert.equal(ready?.status,200);
  assert.equal(await ready.text(),'');
  assert.equal((await fetch(origin+'/healthz',{method:'POST'})).status,403);
  assert.equal((await fetch(origin+'/fetch',{method:'POST'})).status,403);
  assert.equal((await fetch(origin+'/fetch',{method:'POST',headers:{authorization:'Bearer invalid'}})).status,403);
  assert.equal((await fetch(origin+'/fetch',{method:'POST',headers:{authorization:'Bearer '+token},body:'{}'})).status,422);
});
