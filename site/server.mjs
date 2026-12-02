import {identifySeries,familySlug} from './owner/journal-series.js';
import {renderGuideList,modelSlug} from './catalog-pages.mjs';
import { createServer } from 'node:http';
import { createReadStream } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import { dirname, extname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { pipeline } from 'node:stream/promises';
import {acceptPublication,publicRead,publishedList,publishedCounts} from './published-store.mjs';

import {analyticsEndpoint,forwardAnalytics} from './analytics-proxy.mjs';
import {engineerEndpoint,forwardEngineer} from './engineer-proxy.mjs';

const collector = analyticsEndpoint(process.env.FIELD_GUIDE_ANALYTICS_ORIGIN);
const engineer = process.env.FIELD_GUIDE_ENGINEER_ENABLED==='1' ? engineerEndpoint(process.env.FIELD_GUIDE_ENGINEER_API_ORIGIN) : null;
const dist = resolve(dirname(fileURLToPath(import.meta.url)), 'dist');
const legacyModels=new Map(JSON.parse(await readFile(new URL('catalog.json',import.meta.url),'utf8')).map(m=>[modelSlug(m.id),m.seriesId]));
const types = {'.html':'text/html; charset=utf-8','.css':'text/css; charset=utf-8','.js':'text/javascript; charset=utf-8','.json':'application/json; charset=utf-8','.webp':'image/webp','.png':'image/png','.jpg':'image/jpeg','.jpeg':'image/jpeg','.svg':'image/svg+xml','.ico':'image/x-icon'};
const uuid = '[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}';
const seriesApi = /^\/api\/public\/series\/[A-Za-z0-9_-]+\/flows$/;
const flowApi = /^\/api\/public\/flows\/[a-z0-9][a-z0-9-]{0,79}$/;
const releaseApi = new RegExp('^/api/public/releases/('+uuid+')(?:/(steps/resolve|media/[A-Za-z0-9_][A-Za-z0-9._-]{0,95}))?$');

function sendError(res, status, message) {
  res.writeHead(status, {'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'}).end(JSON.stringify({error:message}));
}

async function routeApi(req, res, path, language) {
  const release = releaseApi.exec(path);
  res.setHeader('Content-Language',language);
  res.setHeader('Vary','Cookie');
  if (!(seriesApi.test(path) || flowApi.test(path) || release)) return sendError(res,404,language==='en'?'Endpoint not found':'未找到车主接口');
  if (req.method !== (release?.[2] ? 'POST' : 'GET')) return sendError(res,405,language==='en'?'Method not allowed':'请求方法不匹配');
  return publicRead(req,res,path,language);
}

function seriesContent(code,language) {
  const guides=publishedList(code,language).map(flow=>({
    ...flow,
    href:'/guides/'+encodeURIComponent(flow.slug)+'/?'+new URLSearchParams({series:familySlug(code),lang:language})
  }));
  return renderGuideList(guides,language);
}

async function serve(req,res) {
  res.setHeader('X-Content-Type-Options','nosniff');
  res.setHeader('Referrer-Policy','strict-origin-when-cross-origin');
  const url=new URL(req.url,'http://localhost');
  const path=decodeURIComponent(url.pathname);
  if(path.startsWith('/api/internal/') || path.startsWith('/api/engineer/'))return forwardEngineer(req,res,url,engineer);
  if(path==='/compact' || path.startsWith('/compact/')){
    res.setHeader('X-Robots-Tag','noindex, nofollow');
    res.setHeader('Referrer-Policy','no-referrer');
    if(!engineer)return sendError(res,404,'Page unavailable');
  }
  if(path==='/api/events') return forwardAnalytics(req,res,collector,process.env.FIELD_GUIDE_ANALYTICS_PROXY_KEY);
  if(path.startsWith('/_melody/')) return acceptPublication(req,res,path);
  if((path==='/admin/' || path==='/admin') && ['GET','HEAD'].includes(req.method)){
    res.writeHead(302,{Location:'https://workbench-production-ebe0b854.up.railway.app/admin/','Cache-Control':'no-store'}).end();
    return;
  }
  const param=url.searchParams.get('lang');
  const explicit=param==='en'||param==='zh';
  const saved=(req.headers.cookie||'').match(/(?:^|;\s*)field_guide_lang=(en|zh)(?:;|$)/)?.[1];
  const language=explicit?param:saved||'en';
  if(path.startsWith('/api/')){
    if(param!==null && !explicit)return sendError(res,400,'Unsupported language');
    return routeApi(req,res,path,language);
  }
  if(req.method!=='GET' && req.method!=='HEAD') return sendError(res,405,language==='en'?'Method not allowed':'请求方法不匹配');
  if(/\/index(?:\.zh)?\.html$/.test(path)) {
    if(path.endsWith('/index.zh.html') && !explicit)url.searchParams.set('lang','zh');
    url.pathname=url.pathname.slice(0,url.pathname.lastIndexOf('/')+1);
    res.writeHead(302,{Location:url.pathname+url.search,'Cache-Control':'no-store'}).end();
    return;
  }
  if(/[\\\x00-\x1f]/.test(path) || path.split('/').includes('..')) return sendError(res,404,'未找到页面');
  const seriesRoute=/^\/series\/([a-z0-9_-]+)\/?$/i.exec(path)?.[1];
  const seriesId=identifySeries(seriesRoute);
  const legacyModel=/^\/models\/([a-z0-9_-]+)\/?$/i.exec(path)?.[1];
  const guideRoute=/^\/guides\/[a-z0-9][a-z0-9-]{0,79}\/?$/.test(path);
  const requestedId=identifySeries(url.searchParams.get('series'));
  let destination;
  if(seriesId && path!=='/series/'+familySlug(seriesId)+'/') destination='/series/'+familySlug(seriesId)+'/';
  else if(legacyModel && legacyModels.has(legacyModel.toLowerCase())) destination='/series/'+familySlug(legacyModels.get(legacyModel.toLowerCase()))+'/';
  else if(guideRoute && requestedId && url.searchParams.get('series')!==familySlug(requestedId)){
    url.searchParams.set('series',familySlug(requestedId)); destination=path;
  } else if((path==='/' && url.searchParams.has('q')) || path==='/series.html') destination='/series/';
  if(destination){
    res.writeHead(302,{Location:destination+url.search,'Cache-Control':'no-store'}).end();
    return;
  }
  let file=resolve(dist,'.'+path);
  if(/^\/guides\/[a-z0-9][a-z0-9-]{0,79}\/?$/.test(path)) file=join(dist,'guides','index.html');
  if(file!==dist && !file.startsWith(dist+sep)) return sendError(res,404,'未找到页面');
  let info=await stat(file).catch(()=>null);
  if(info?.isDirectory()) {
    if(!url.pathname.endsWith('/')) {res.writeHead(308,{Location:url.pathname+'/'+url.search}).end();return;}
    file=join(file,'index.html');
    info=await stat(file).catch(()=>null);
  }
  if(!info?.isFile()) return sendError(res,404,language==='en'?'Page not found':'未找到页面');
  if(extname(file)==='.html'){
    if(language==='zh' && file.endsWith(sep+'index.html')){
      const translated=join(dirname(file),'index.zh.html');
      if((await stat(translated).catch(()=>null))?.isFile())file=translated;
    }
    if(explicit)res.setHeader('Set-Cookie','field_guide_lang='+language+'; Max-Age=31536000; Path=/; HttpOnly; SameSite=Lax'+(process.env.NODE_ENV==='production'?'; Secure':''));
    let html=await readFile(file,'utf8');
    if(engineer && file.startsWith(join(dist,'guides')+sep))html=html.replace('<html lang=', '<html data-compact="enabled" lang=');
    if(collector && file.startsWith(join(dist,'guides')+sep)) html=html.replace('<html ', '<html data-analytics="enabled" ');
    if(seriesId)html=html.replace(/<!--published-flows-->[\s\S]*?<!--\/published-flows-->/,()=>seriesContent(seriesId,language));
    if(path==='/series/'){
      const counts=publishedCounts(language);
      html=html.replace(/<!--count-([a-z0-9-]+)-->/g,(_,slug)=>{
        const n=counts.get(identifySeries(slug)) || 0;
        if(language==='zh')return n ? n+' 篇指南' : '暂无笔记';
        return n ? n+(n===1?' guide':' guides') : 'No entries yet';
      });
    }
    res.writeHead(200,{'Content-Type':types['.html'],'Content-Language':language,'Cache-Control':'private, no-store','Vary':'Cookie','Content-Length':Buffer.byteLength(html)});
    res.end(req.method==='HEAD'?undefined:html);
    return;
  }
  res.writeHead(200,{'Content-Type':types[extname(file)]||'application/octet-stream','Content-Length':info.size,
    'Cache-Control':/\.[0-9a-f]{12}\./.test(file)?'public,max-age=31536000,immutable':'no-cache'});
  if(req.method==='HEAD') res.end();
  else await pipeline(createReadStream(file),res);
}

const server=createServer({requestTimeout:65000},(req,res)=>serve(req,res).catch(()=>{
  if(!res.headersSent && !res.destroyed) sendError(res,400,'请求无法处理');
  else if(!res.destroyed) res.destroy();
}));
server.listen(Number(process.env.PORT||3000),process.env.HOST||'0.0.0.0');
