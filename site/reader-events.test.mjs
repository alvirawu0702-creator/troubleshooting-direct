import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {createReaderEvents,internalTraffic} from './owner/reader-events.js';
import {analyticsEndpoint,forwardAnalytics} from './analytics-proxy.mjs';

class Storage {
  getItem(key) {return this[key] ?? null;}
  setItem(key,value) {this[key]=String(value);}
  removeItem(key) {delete this[key];}
}
function reader(localStorage = new Storage(),sessionStorage = new Storage()) {
  const timers=[], calls=[], beacons=[];
  const env=Object.assign(new EventTarget(),{
    crypto, localStorage, sessionStorage, location:{search:'?lang=en'},
    navigator:{sendBeacon:(url,data)=>beacons.push({url,data})},
    document:Object.assign(new EventTarget(),{documentElement:{dataset:{analytics:'enabled'}}}),
    setTimeout:fn=>{timers.push(fn);return timers.length;},
    fetch:async (url,options)=>{
      const {events}=JSON.parse(options.body);
      calls.push(events);
      return Response.json({accepted:events.length,duplicates:0,excluded:0});
    }
  });
  return {env,timers,calls,beacons};
}

test('an anonymous visit survives retry, offline refresh and navigation without changing event IDs',async()=>{
  const {env,timers,beacons} = reader();
  const tracker = createReaderEvents(env);
  const state = {flowId:'flow-a',releaseId:crypto.randomUUID(),analytics:{attempt:tracker.newId()}};
  const open=tracker.emit('flow_open',state);
  const click=tracker.emit('action_click',state,{step_id:'first',action_id:'next',answers:[]});
  tracker.emit('step_view',state,{step_id:'last',view_kind:'complete',answers:[{stepId:'first',actionId:'next'}],via_event_id:click});
  env.fetch=async()=>{throw Error('offline');};
  timers.shift()();
  await new Promise(resolve=>setImmediate(resolve));
  env.dispatchEvent(new Event('pagehide'));
  const beacon=JSON.parse(await beacons[0].data.text());
  assert.deepEqual(beacon.events.map(e=>e.seq),[1,2,3]);
  assert.equal(beacon.events[0].event_id,open);
  assert.equal(beacon.events[2].via_event_id,click);
  const resumed=reader(env.localStorage,env.sessionStorage);
  const next=createReaderEvents(resumed.env);
  next.emit('nav_click',state,{step_id:'last',action_id:'back',answers:[]});
  resumed.timers.shift()();
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(resumed.calls[0][0].event_id,open);
  assert.deepEqual(resumed.calls[0].map(e=>e.seq),[1,2,3,4]);
  assert.deepEqual(Object.keys(env.localStorage),[]);
});

test('excluded and unconfigured pages produce no events',()=>{
  for(const query of ['?traffic=preview','?traffic=internal','?test=1','?review']) {
    const {env,timers}=reader();env.location.search=query;
    assert.ok(internalTraffic(query));
    assert.equal(createReaderEvents(env),null);
    assert.deepEqual(timers,[]);
  }
  const {env}=reader();env.document.documentElement.dataset={};
  assert.equal(createReaderEvents(env),null);
});

async function listen(server) {
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  return 'http://127.0.0.1:'+server.address().port;
}
test('the same-origin proxy forwards only events, signing a private anonymous rate key',async t=>{
  const seen=[];
  const upstream=createServer(async(req,res)=>{
    const chunks=[];for await(const chunk of req)chunks.push(chunk);
    seen.push({path:req.url,headers:req.headers,data:JSON.parse(Buffer.concat(chunks).toString())});
    res.setHeader('content-type','application/json');
    res.end(JSON.stringify({accepted:1,duplicates:0,excluded:0}));
  });
  const endpoint=analyticsEndpoint(await listen(upstream));
  const proxy=createServer((req,res)=>forwardAnalytics(req,res,endpoint,'disposable-test-key'));
  const origin=await listen(proxy);
  t.after(()=>Promise.all([proxy,upstream].map(server=>new Promise(resolve=>server.close(resolve)))));
  const send=(body,headers={})=>fetch(origin+'/api/events',{method:'POST',headers:{'content-type':'application/json',...headers},body:JSON.stringify(body)});
  const data={traffic:'public',events:[{event_id:crypto.randomUUID()}]};
  assert.equal((await send(data,{origin,cookie:'discard-me',authorization:'discard-me','x-field-guide-client':'discard-me'})).status,200);
  assert.equal(seen.length,1);
  assert.equal(seen[0].path,'/api/events');
  assert.deepEqual(seen[0].data,data);
  assert.equal(seen[0].headers.cookie,undefined);
  assert.equal(seen[0].headers.authorization,undefined);
  assert.match(seen[0].headers['x-field-guide-client'],/^[a-f0-9]{64}$/);
  assert.equal((await send(data,{origin:'https://example.org'})).status,403);
  assert.deepEqual(await (await send({...data,traffic:'preview'})).json(),{accepted:0,duplicates:0,excluded:1});
  assert.equal((await send({...data,events:[]})).status,422);
  assert.equal(seen.length,1);
  assert.equal(analyticsEndpoint('http://public.example.org'),null);
  assert.equal(analyticsEndpoint('https://example.org/other'),null);
});
