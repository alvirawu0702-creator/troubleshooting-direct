import {Readable} from 'node:stream';
import {pipeline} from 'node:stream/promises';

// Only expose the reader's own routes and dedicated host-only cookies.
const releasePath=/^\/api\/internal\/releases\/[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}\/(?:engineer-view|media\/[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,95})$/;
const authPath=/^\/api\/engineer\/auth\/(login|callback|me|logout)$/;
const sessionCookie=/^__Host-flow-engineer-(?:session|login|return)=/;

export function engineerEndpoint(value) {
  if(!value)return null;
  try {
    const url=new URL(value);
    if(url.username || url.password || url.pathname!=='/' || url.search || url.hash)return null;
    if(url.protocol==='https:' || (url.protocol==='http:' && ['127.0.0.1','[::1]','localhost'].includes(url.hostname)))return url.origin;
  } catch {}
  return null;
}

function reject(res,status) {
  res.writeHead(status,{'Content-Type':'application/json; charset=utf-8'}).end(JSON.stringify({error:'Engineer reader unavailable'}));
}

export async function forwardEngineer(req,res,url,endpoint) {
  res.setHeader('Cache-Control','private, no-store');
  res.setHeader('Vary','Cookie');
  res.setHeader('Referrer-Policy','no-referrer');
  const auth=authPath.exec(url.pathname)?.[1];
  if(!endpoint || (!auth && !releasePath.test(url.pathname)))return reject(res,404);
  const logout=auth==='logout';
  if(req.method!==(logout?'POST':'GET'))return reject(res,405);
  const headers=new Headers();
  const cookies=(req.headers.cookie||'').split(';').map(v=>v.trim()).filter(v=>sessionCookie.test(v));
  if(cookies.length)headers.set('cookie',cookies.join('; '));
  if(logout){
    let origin;
    try {origin=new URL(req.headers.origin);} catch {return reject(res,403);}
    if(origin.origin!==req.headers.origin || origin.host!==req.headers.host || req.headers['sec-fetch-site']==='cross-site')return reject(res,403);
    headers.set('origin',origin.origin);
    if(typeof req.headers['x-csrf-token']==='string')headers.set('x-csrf-token',req.headers['x-csrf-token']);
    headers.set('content-type','application/json');
  }
  const controller=new AbortController();
  const close=()=>controller.abort();
  res.once('close',close);
  try {
    const upstream=await fetch(endpoint+url.pathname+url.search,{method:req.method,headers,body:logout?'{}':undefined,
      redirect:'manual',signal:AbortSignal.any([controller.signal,AbortSignal.timeout(30000)])});
    const issued=upstream.headers.getSetCookie().filter(value=>sessionCookie.test(value));
    if(issued.length && auth)res.setHeader('Set-Cookie',issued);
    if(upstream.status>=300 && upstream.status<400){
      const location=upstream.headers.get('location');
      const local=location?.startsWith('/compact/?');
      let allowed=auth==='callback' && local;
      if(auth==='login' && location){
        try{const next=new URL(location);allowed=next.origin==='https://accounts.feishu.cn' && !next.username && !next.password;}catch{}
      }
      await upstream.body?.cancel();
      if(!allowed)return reject(res,502);
      res.writeHead(upstream.status,{Location:location}).end();
      return;
    }
    res.statusCode=upstream.status;
    res.setHeader('Content-Type',upstream.headers.get('content-type')||'application/octet-stream');
    if(upstream.body)await pipeline(Readable.fromWeb(upstream.body),res);
    else res.end();
  } catch {
    if(!res.destroyed && !res.headersSent)reject(res,503);
    else if(!res.destroyed)res.destroy();
  } finally {res.off('close',close);}
}
