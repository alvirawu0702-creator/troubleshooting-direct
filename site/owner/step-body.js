import {getBodyLayout,mediaKind} from './body-layout.js';

const textBlock=block=>block.type==='paragraph' || block.type==='list';

// Render only references the caller can resolve on the current step.
export function renderStepBody(step,{asset,link}) {
  const content=document.createElement('div');
  content.className='step-body-content';
  const assets=new Map((step.media||[]).map(m=>[m.assetId,m]));
  const links=new Map((step.supplements||[]).map(m=>[m.url,m]));
  const videoUrls=new Set((step.supplements||[]).filter(ref=>['video','video-page'].includes(mediaKind(ref))).map(ref=>ref.url));
  const clean=text=>text.replace(/\[([^\]\n]*)\]\((https?:\/\/[^\s)]+)\)/gi,(match,label,url)=>
    videoUrls.has(url)?(/^(?:视频|操作视频|视频链接|video|watch video|link|https?:\/\/\S+)$/i.test(label.trim())?'':label):match)
    .replace(/https?:\/\/[^\s<>"“”，。；！？）】]+/gi,match=>{
      const url=match.replace(/[.,;:!?)\]]+$/g,'');
      return videoUrls.has(url)?match.slice(url.length):match;
    }).trim();
  for(const block of getBodyLayout(step)) {
    let child;
    if(block.type==='paragraph') {
      const text=clean(block.text);if(!text)continue;
      child=document.createElement('p');child.textContent=text;
    } else if(block.type==='list') {
      child=document.createElement(block.ordered?'ol':'ul');
      for(const value of block.items) {
        const text=clean(value);if(!text)continue;
        const li=document.createElement('li');li.textContent=text;child.append(li);
      }
      if(!child.children.length)continue;
    } else if(block.type==='asset' && assets.has(block.assetId)) child=asset(assets.get(block.assetId));
    else if(block.type==='link' && links.has(block.url)) child=link(links.get(block.url));
    if(child) content.append(child);
  }
  return content;
}

export {getBodyLayout};
export {mediaKind} from './body-layout.js';

function videoSite(url) {
  if(!url || !['https:','http:'].includes(url.protocol) || url.port || url.username || url.password) return null;
  const host=url.hostname, path=url.pathname;
  if(['youtube.com','www.youtube.com','m.youtube.com','youtu.be','www.youtube-nocookie.com'].includes(host)) {
    const id=host==='youtu.be'?path.slice(1):path==='/watch'?url.searchParams.get('v'):path.match(/^\/(?:embed|shorts|live)\/([\w-]+)\/?$/)?.[1];
    if(/^[\w-]{11}$/.test(id||''))return 'https://www.youtube-nocookie.com/embed/'+id+'?autoplay=1';
  }
  if(['vimeo.com','www.vimeo.com','player.vimeo.com'].includes(host)) {
    const match=path.match(/^\/(?:video\/)?(\d{1,12})(?:\/([a-z\d]{6,32}))?\/?$/i);
    if(match) {
      const token=match[2] || url.searchParams.get('h');
      return 'https://player.vimeo.com/video/'+match[1]+'?autoplay=1'+(token && /^[a-z\d]{6,32}$/i.test(token)?'&h='+token:'');
    }
  }
  if(['bilibili.com','www.bilibili.com','m.bilibili.com','player.bilibili.com'].includes(host)) {
    const id=host==='player.bilibili.com' && path==='/player.html' ? url.searchParams.get('bvid') || ('av'+(url.searchParams.get('aid')||'')):
      path.match(/^\/video\/(BV[a-zA-Z\d]{10}|av\d{1,15})\/?$/)?.[1];
    const key=/^BV[a-zA-Z\d]{10}$/.test(id||'')?'bvid='+id:/^av\d{1,15}$/.test(id||'')?'aid='+id.slice(2):'';
    if(key) {
      const part=url.searchParams.get('p') || url.searchParams.get('page');
      return 'https://player.bilibili.com/player.html?'+key+'&autoplay=1'+(/^[1-9]\d{0,3}$/.test(part||'')?'&page='+part:'');
    }
  }
  return null;
}

// Remote pages never control the frame URL. Each supported site uses an exact host and video identifier.
export function renderStepVideo({title,kind,src,remote=false,poster}) {
  const t=(en,zh)=>document.documentElement.lang.toLowerCase().startsWith('zh')?zh:en;
  const figure=document.createElement('figure');figure.className='step-media-preview step-video';
  const name=String(title||'').replace(/https?:\/\/\S+/gi,'').replace(/[\[\]()]$/g,'').trim() || t('Instructional video','操作视频');
  const caption=document.createElement('figcaption');caption.textContent=name;
  let url;
  try {url=remote?new URL(src):new URL(src,location.href);} catch { /* unavailable source */ }
  const valid=url && !url.username && !url.password && (['http:','https:'].includes(url.protocol) || (!remote && url.protocol==='blob:'));
  const embed=valid && remote?videoSite(url):null;
  const native=valid && !embed && kind==='video' && (!remote || url.protocol==='https:');
  const stage=document.createElement('div');stage.className='step-video-stage';
  const status=document.createElement('p');status.className='step-video-status';status.setAttribute('role','status');status.hidden=true;
  const openSite=()=>window.open(url.href,'_blank','noopener,noreferrer');
  function control(text,handler,style) {
    const b=document.createElement('button');b.type='button';b.className=style;b.textContent=text;b.onclick=handler;return b;
  }
  const originalLabel=t('Watch on original site','在原站播放');
  const backup=control(originalLabel,openSite,'step-video-original');backup.hidden=true;
  function showFailure() {
    status.textContent=t('This video could not be played.','视频暂时无法播放。');status.hidden=false;backup.hidden=!(remote && valid);
  }
  let player;
  if(native) {
    player=document.createElement('video');player.controls=true;player.playsInline=true;player.preload='none';
    player.setAttribute('aria-label',name);player.src=url.href;
    player.addEventListener('error',showFailure);
    stage.append(player);
  }
  const cover=control(native || embed?t('Play video','播放视频'):originalLabel,()=>{
    if(!native && !embed){if(valid)openSite();return;}
    cover.hidden=true;status.hidden=true;
    if(native) {
      player.focus();
      player.play().catch(error=>{if(stage.isConnected && error.name!=='AbortError')showFailure();});
    } else {
      const frame=document.createElement('iframe');frame.title=name;frame.allowFullscreen=true;
      frame.referrerPolicy='strict-origin-when-cross-origin';frame.allow='autoplay; fullscreen; picture-in-picture; encrypted-media';
      frame.setAttribute('sandbox','allow-scripts allow-same-origin allow-presentation');frame.addEventListener('error',showFailure);
      frame.src=embed;stage.prepend(frame);backup.hidden=false;
      frame.focus();
    }
  },'step-video-cover');
  if(!valid){cover.disabled=true;cover.textContent=t('Video link unavailable','视频地址不可用');}
  const label=document.createElement('span');label.textContent=cover.textContent;cover.replaceChildren(label);
  stage.append(cover);figure.append(stage,caption,status,backup);
  if(poster)setVideoPoster(figure,poster);
  return figure;
}

export function setVideoPoster(figure,poster) {
  const cover=figure.querySelector('.step-video-cover'),player=figure.querySelector('video');
  if(cover && poster) {
    try {
      const u=new URL(poster,location.href);
      if(!u.username && !u.password && (u.protocol==='https:' || u.protocol==='blob:' || u.origin===location.origin)) {
        const image=document.createElement('img');image.alt='';image.referrerPolicy='no-referrer';image.loading='lazy';image.src=u.href;
        image.onerror=()=>image.remove();cover.prepend(image);if(player)player.poster=u.href;
      }
    } catch { /* Keep the local play cover if no picture can be shown. */ }
  }
}

export function mediaPosition(step,ref,onMove) {
  const layout=getBodyLayout(step);
  const matches=block=>(ref.assetId && block.type==='asset' && block.assetId===ref.assetId) ||
    (ref.url && block.type==='link' && block.url===ref.url);
  const index=layout.findIndex(matches);
  const texts=layout.filter(textBlock);
  if(index<0 || !texts.length) return null;
  const label=document.createElement('label');label.className='de-field';
  const title=document.createElement('span');title.textContent='在说明中的位置';
  const select=document.createElement('select');select.append(new Option('正文开头','0'));
  texts.forEach((block,i)=>{
    const excerpt=(block.text||block.items.join('、')).slice(0,42);
    select.append(new Option('第 '+(i+1)+' 段后 · '+excerpt,String(i+1)));
  });
  select.value=String(layout.slice(0,index).filter(textBlock).length);
  select.onchange=()=>{
    const next=layout.filter(block=>!matches(block));
    const count=Number(select.value);
    const anchor=count?next.indexOf(texts[count-1])+1:0;
    next.splice(anchor,0,layout[index]);step.bodyLayout=next;onMove();
  };
  label.append(title,select);
  return label;
}
