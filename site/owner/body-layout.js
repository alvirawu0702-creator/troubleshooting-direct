// The body owns the words. Layout records reading order, and media are resolved
// exclusively against the caller's (possibly permission-filtered) collections.
const listPrefix=/^\s*(?:(\d{1,4})(?:[.．](?!\d)|[)、])\s*|[-*]\s+|[•●▪]\s*)(.+)$/u;
export function bodyText(parts) {
  return parts.flatMap(p=>p.type==='paragraph'?[p.text]:
    p.type==='list'?[p.items.map((text,i)=>(p.ordered?(i+1)+'. ':'- ')+text).join('\n')]:[]).join('\n\n');
}
export function readTextParts(body='') {
  const parts=[];
  let list;
  for(const raw of String(body??'').split(/\r\n?|\n/u)) {
    const text=raw.trim();
    if(!text){list=null;continue;}
    const match=listPrefix.exec(text);
    if(match && (!match[1] || Number(match[1])===1 || (list?.ordered && Number(match[1])===list.items.length+1))){
      const ordered=!!match[1];
      if(!list || list.ordered!==ordered){list={type:'list',ordered,items:[]};parts.push(list);}
      list.items.push(match[2]);continue;
    }
    list=null;
    parts.push({type:'paragraph',text});
  }
  return parts;
}
export function instructionSentences(text) {
  if(!text)return [];
  if(typeof Intl.Segmenter==='function') {
    const segmenter=/[\u3400-\u9fff]/u.test(text)?chineseSentences:latinSentences;
    return Array.from(segmenter.segment(text),s=>s.segment.trim()).filter(Boolean);
  }
  return [text];
}
const chineseSentences=typeof Intl.Segmenter==='function'?new Intl.Segmenter('zh',{granularity:'sentence'}):null;
const latinSentences=typeof Intl.Segmenter==='function'?new Intl.Segmenter('en',{granularity:'sentence'}):null;
function readable(part) {
  if(part.type!=='paragraph' || part.text.length<160)return [part];
  const chunks=[];
  let line='';
  for(const sentence of instructionSentences(part.text)) {
    if(line && (line.length>=100 || line.length+sentence.length>175)){chunks.push({type:'paragraph',text:line});line='';}
    const separate=line && !/[\u3400-\u9fff。！？]$/u.test(line)?' ':'';
    line+=separate+sentence;
  }
  if(line)chunks.push({type:'paragraph',text:line});
  return chunks;
}
const textPart=p=>p?.type==='paragraph' && typeof p.text==='string' ||
  p?.type==='list' && typeof p.ordered==='boolean' && Array.isArray(p.items) && p.items.every(t=>typeof t==='string');
const refKey=p=>p?.type==='asset' && typeof p.assetId==='string'?'asset:'+p.assetId:
  p?.type==='link' && typeof p.url==='string'?'link:'+p.url:'';
const compareWords=parts=>parts.flatMap(p=>p.type==='list'?p.items:[p.text]).join(' ').trim().replace(/\s+/gu,' ').replace(/([。！？])\s+(?=\p{Script=Han})/gu,'$1');
function webMedia(url) {
  if(typeof url!=='string')return false;
  try {const u=new URL(url);return ['http:','https:'].includes(u.protocol) && !u.username && !u.password;} catch {return false;}
}
export function mediaKind(ref) {
  if(!ref)return undefined;
  if(ref.kind==='image' || ref.kind==='video')return ref.kind;
  if(!webMedia(ref.url))return undefined;
  const u=new URL(ref.url);
  if(/\.(?:mp4|webm|m4v|ogv)$/i.test(u.pathname))return 'video';
  if(ref.kind==='video-page' || ['www.youtube.com','youtube.com','m.youtube.com','youtu.be','www.youtube-nocookie.com',
    'vimeo.com','www.vimeo.com','player.vimeo.com','bilibili.com','www.bilibili.com','m.bilibili.com','player.bilibili.com'].includes(u.hostname)
    || /\bvideo\b|视频/i.test(String(ref.title||'').replace(/https?:\/\/\S+/gi,''))) return 'video-page';
  return undefined;
}
export function getBodyLayout(step) {
  const refs=new Map(),links=new Set();
  for(const m of (Array.isArray(step?.media)?step.media:[]))if(typeof m?.assetId==='string')refs.set('asset:'+m.assetId,{type:'asset',assetId:m.assetId});
  for(const s of (Array.isArray(step?.supplements)?step.supplements:[]))if(mediaKind(s) && webMedia(s.url)){
    refs.set('link:'+s.url,{type:'link',url:s.url});links.add(s.url);
  }
  const displaysOnlyMedia=p=>{
    if(p.type!=='paragraph')return false;
    const url=p.text.match(/^\[[^\]\n]*\]\((https?:\/\/[^\s]+)\)$/i)?.[1]??p.text;
    return links.has(url);
  };
  const current=readTextParts(step?.body).filter(p=>!displaysOnlyMedia(p));
  const saved=Array.isArray(step?.bodyLayout)?step.bodyLayout:[];
  const oldText=saved.filter(textPart).filter(p=>!displaysOnlyMedia(p));
  const result=[];
  function take(p){
    const key=refKey(p);
    if(refs.has(key)){result.push(refs.get(key));refs.delete(key);}
  }
  if(oldText.length && compareWords(oldText)===compareWords(current) &&
    (!String(step.body).includes('\n') || bodyText(oldText)===bodyText(current))) {
    for(const p of saved) {
      if(textPart(p)){if(!displaysOnlyMedia(p))result.push(p.type==='list'?{type:'list',ordered:p.ordered,items:[...p.items]}:{type:'paragraph',text:p.text});}
      else take(p);
    }
  } else {
    const parts=current.flatMap(readable);
    // On a plain-text-only edit retain the relative location of existing media.
    let seen=0,used=0;
    for(const p of saved) {
      if(textPart(p)){if(!displaysOnlyMedia(p))seen++;continue;}
      if(!refs.has(refKey(p)))continue;
      const split=oldText.length?Math.round(parts.length*seen/oldText.length):parts.length;
      result.push(...parts.slice(used,split));used=split;
      take(p);
    }
    result.push(...parts.slice(used));
  }
  return [...result,...refs.values()];
}
