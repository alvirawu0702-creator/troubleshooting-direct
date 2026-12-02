import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {engineerEndpoint,forwardEngineer} from './engineer-proxy.mjs';

async function listen(t,handler){
  const server=createServer(handler);
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  return 'http://127.0.0.1:'+server.address().port;
}
test('only configured TLS or loopback origins are used',()=>{
  for(const url of ['', 'http://example.com','https://name@example.com','https://example.com/admin','https://example.com/?x=1'])assert.equal(engineerEndpoint(url),null);
  assert.equal(engineerEndpoint('https://example.com/'),'https://example.com');
  assert.equal(engineerEndpoint('http://127.0.0.1:3090'),'http://127.0.0.1:3090');
});
test('engineer proxy isolates cookies, resources, redirects and logout',async t=>{
  const calls=[];
  const upstream=await listen(t,(req,res)=>{
    calls.push({url:req.url,cookie:req.headers.cookie,origin:req.headers.origin,csrf:req.headers['x-csrf-token']});
    res.setHeader('set-cookie',['__Host-flow-engineer-session=sample; Path=/; HttpOnly; Secure','other=not-forwarded']);
    if(req.url.includes('/login'))res.writeHead(302,{location:'https://accounts.feishu.cn/open-apis/authen/v1/authorize'});
    else if(req.url.includes('/callback'))res.writeHead(302,{location:'/compact/?slug=demo'});
    else res.writeHead(200,{'content-type':'application/json'});
    res.end('{}');
  });
  const site=await listen(t,(req,res)=>forwardEngineer(req,res,new URL(req.url,'http://localhost'),upstream));
  const r='/api/internal/releases/abcdabcd-abcd-abcd-abcd-abcdabcdabcd/';
  const opts={headers:{cookie:'field_guide_lang=zh; __Host-flow-admin-session=demo; __Host-flow-engineer-session=sample'},redirect:'manual'};
  for(const path of [r+'engineer-view?slug=demo',r+'media/poster?slug=demo']){
    const response=await fetch(site+path,opts);
    assert.equal(response.status,200);
    assert.equal(response.headers.getSetCookie().length,0);
    assert.equal(response.headers.get('cache-control'),'private, no-store');
    assert.equal(calls.at(-1).cookie,'__Host-flow-engineer-session=sample');
    assert.equal(calls.at(-1).url,path);
  }
  for(const path of ['/api/engineer/auth/login','/api/engineer/auth/callback']){
    const response=await fetch(site+path,opts);
    assert.equal(response.status,302);
    assert.equal(response.headers.getSetCookie().length,1);
    assert.ok(response.headers.get('location'));
  }
  const before=calls.length;
  assert.equal((await fetch(site+'/api/internal/members')).status,404);
  assert.equal((await fetch(site+'/api/engineer/auth/logout',{method:'POST',headers:{origin:'https://example.org'}})).status,403);
  assert.equal(calls.length,before);
  assert.equal((await fetch(site+'/api/engineer/auth/logout',{method:'POST',headers:{origin:site,'x-csrf-token':'sample'}})).status,200);
  assert.equal(calls.at(-1).origin,site);
  assert.equal(calls.at(-1).csrf,'sample');
});
