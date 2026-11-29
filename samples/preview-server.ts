import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { readFile } from 'node:fs/promises';
import {videoFrameSources} from '../src/media.ts';

function port(value:string|undefined, fallback:number) {
  if (value===undefined) return fallback;
  const number=Number(value);
  if (!/^\d+$/.test(value) || !Number.isInteger(number) || number<1 || number>65535)
    throw new Error('本地端口须在 1 到 65535 之间');
  return number;
}

const listenPort=port(process.env.PREVIEW_PORT,3001);
const apiPort=port(process.env.DEMO_API_PORT,3000);
if (listenPort===apiPort) throw new Error('试走页和后端需要使用不同的本地端口');
const host='127.0.0.1:'+listenPort;
const origin='http://'+host;
const backend='http://127.0.0.1:'+apiPort;
const entry='/troubleshoot/alarm-14';
const flowPage=/^\/troubleshoot\/[a-z0-9][a-z0-9-]{0,79}$/;
const flowSummary=/^\/api\/public\/flows\/[a-z0-9][a-z0-9-]{0,79}$/;
const release=/^\/api\/public\/releases\/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}(\/steps\/resolve|\/media\/[a-zA-Z0-9_][a-zA-Z0-9._-]{0,95})?$/;
const files=new Map([
  [entry,['index.html','text/html']],
  ['/app.js',['app.js','text/javascript']],
  ['/style.css',['style.css','text/css']],
  ['/step-body.js',['../../admin/step-body.js','text/javascript']],
  ['/body-layout.js',['../../admin/body-layout.js','text/javascript']],
  ['/service-links.js',['../../admin/service-links.js','text/javascript']],
]);

function fail(res:ServerResponse, status:number, message:string) {
  res.writeHead(status,{'Content-Type':'application/json; charset=utf-8'}).end(JSON.stringify({error:message}));
}

async function serve(req:IncomingMessage,res:ServerResponse) {
  res.setHeader('Cache-Control','no-store');
  res.setHeader('X-Content-Type-Options','nosniff');
  res.setHeader('Referrer-Policy','no-referrer');
  res.setHeader('Content-Security-Policy',`default-src 'self'; img-src 'self' blob: https:; media-src 'self' blob: https:; frame-src ${videoFrameSources}; object-src 'none'; frame-ancestors 'none'; base-uri 'none'`);
  if (req.headers.host!==host) return fail(res,403,'仅接受本机试走页请求');
  const path=req.url?.split('?')[0]??'';
  if (req.method==='GET') {
    if (path==='/') return res.writeHead(302,{Location:entry}).end();
    if (path==='/favicon.ico') return res.writeHead(204).end();
    const file=files.get(flowPage.test(path)?entry:path);
    if (file) {
      const bytes=await readFile(new URL('./preview/'+file[0],import.meta.url));
      return res.writeHead(200,{'Content-Type':file[1]+'; charset=utf-8'}).end(bytes);
    }
  }
  const match=release.exec(path);
  const post=Boolean(match?.[1]);
  if (!(match || flowSummary.test(path))) return fail(res,404,'未找到此页面');
  if (req.method!==(post?'POST':'GET')) return fail(res,405,'请求方法不匹配');
  let body:string|undefined;
  if (post) {
    if ((req.headers.origin!==undefined && req.headers.origin!==origin) || req.headers['sec-fetch-site']==='cross-site')
      return fail(res,403,'不接受跨站请求');
    if (req.headers['content-type']?.split(';')[0].trim().toLowerCase()!=='application/json')
      return fail(res,415,'切步请求须为 JSON');
    const parts:Buffer[]=[];
    let length=0;
    for await (const chunk of req) {
      length+=chunk.length;
      if (length>128*1024) return fail(res,413,'答案路径过长');
      parts.push(Buffer.from(chunk));
    }
    body=Buffer.concat(parts).toString('utf8');
  }
  try {
    const upstream=await fetch(backend+path,{
      method:req.method, headers:post?{'Content-Type':'application/json'}:{}, body,
      redirect:'error', signal:AbortSignal.timeout(6000),
    });
    const bytes=Buffer.from(await upstream.arrayBuffer());
    const mime=upstream.headers.get('content-type') || '';
    const media=upstream.ok && match?.[1]?.startsWith('/media/') && /^(image\/(jpeg|png|webp)|video\/mp4)(?:;|$)/i.test(mime);
    res.writeHead(upstream.status,{'Content-Type':media?mime:'application/json; charset=utf-8'}).end(bytes);
  } catch {
    fail(res,503,'无法读取本地排障服务，请确认示例后端正在运行');
  }
}

const server=createServer({requestTimeout:12000,headersTimeout:10000},(req,res)=>{
  void serve(req,res).catch(()=>{if (!res.headersSent) fail(res,500,'无法载入本地试走页');else res.end();});
});
server.listen(listenPort,'127.0.0.1',()=>console.log('本地排障试走页 '+origin+entry));
