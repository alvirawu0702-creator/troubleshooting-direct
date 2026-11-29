import {parseFragment} from 'parse5';
import {expect} from './errors.ts';
import type {Block} from './intake-parse.ts';
import {webUrl,isHostedVideo} from './media.ts';
import {sourceMediaItem} from './source-media.ts';

type KnowledgeBlock=Block&{sourceAnchor?:{importId:string,blockId:string},authored?:boolean,assetOriginId?:string};
type Source={id:string,blocks:KnowledgeBlock[]};
const esc=(s:string)=>String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]!));
const attr=(n:any,k:string):string=>n.attrs?.find((a:any)=>a.name===k)?.value||'';
const cleanUrl=(s:string)=>{try{return webUrl(s).href}catch{return ''}};
const mediaPath=(source:string,id:string)=>'/admin/api/knowledge/media/'+encodeURIComponent(source)+'/'+encodeURIComponent(id);
const allowed=new Set('p div h1 h2 h3 h4 h5 h6 strong b em i u s sub sup br blockquote ol ul li table thead tbody tfoot tr td th span pre code img video a figure figcaption hr'.split(' '));
const ignored=new Set('script style object embed svg math nav menu form header footer aside template noscript link meta base input button textarea select'.split(' '));
const amount=(value:string)=>Math.min(100,Math.max(1,parseInt(value,10)||1));

function listMarker(b:Block) {
  const l=b.word?.list;if(!l)return '';
  const m=b.generatedMarker??(l.ordered?b.text.match(/^\d+[.)、](?=\s)/u)?.[0]||'':'•');
  if(!b.text.startsWith(m+' '))return '';
  return !l.ordered&&m==='•'||l.ordered&&/^\d+[.)、]$/u.test(m)&&parseInt(m,10)===l.index?m:'';
}
function blockHtml(s:Source,b:Block,stripMarker=false) {
  const marker=stripMarker?listMarker(b):'';
  const mark=' data-kb-block="'+esc(b.id)+'"',label=esc(marker?b.text.slice(marker.length+1):b.text),media=sourceMediaItem(b);
  const src=b.assetId?mediaPath(s.id,b.assetId):cleanUrl(b.url||media?.url||'');
  const asset=b.assetId?' data-kb-asset="'+esc(b.assetId)+'"':'';
  const cover=b.posterAssetId?mediaPath(s.id,b.posterAssetId):cleanUrl(b.posterUrl||'');
  const poster=cover?' poster="'+esc(cover)+'"':'';
  if(media?.kind==='image'&&src)return '<img'+mark+asset+' src="'+esc(src)+'" alt="'+label+'">';
  if(media?.kind==='video'&&src)return '<video controls'+mark+asset+poster+' src="'+esc(src)+'" title="'+label+'"></video>';
  if((b.kind==='link'||media?.kind==='video-page')&&src)return '<a'+mark+' href="'+esc(src)+'"'+(media?.kind==='video-page'?' data-kb-video="'+esc(src)+'"'+(cover?' data-kb-poster="'+esc(cover)+'"':''):'')+'>'+label+'</a>';
  if(media&&!src)return '<span'+mark+' data-kb-kind="'+esc(media.kind)+'">'+label+'（素材待补充）</span>';
  const tag=b.kind==='heading'?'h'+(b.word?.headingLevel||2):'p';
  return '<'+tag+mark+'>'+label+'</'+tag+'>';
}
export function blocksToKnowledgeHtml(s:Source) {
  let result='',list='',lastItem='',lastCell='',lastRow='',lastTable='';
  const closeList=()=>{if(list)result+='</li></'+list+'>';list='';lastItem=''};
  function closeCell(){closeList();if(lastCell)result+='</td>';lastCell=''}
  function closeRow(){closeCell();if(lastRow)result+='</tr>';lastRow=''}
  function closeTable(){closeRow();if(lastTable)result+='</tbody></table>';lastTable=''}
  for(const b of s.blocks) {
    const c=b.word?.cell;
    if(String(c?.table??'')!==lastTable){closeTable();if(c){result+='<table><tbody>';lastTable=String(c.table)}}
    if(c){if(String(c.row)!==lastRow){closeRow();result+='<tr>';lastRow=String(c.row)}
      if(String(c.column)!==lastCell){closeCell();result+='<td'+(c.span>1?' colspan="'+amount(String(c.span))+'"':'')+'>';lastCell=String(c.column)}}
    const l=b.word?.list||b.list, tag=l?(l.ordered?'ol':'ul'):'';
    if(tag!==list){closeList();if(tag){result+='<'+tag+'>';list=tag}}
    if(list){
      const item=b.word?'p'+b.word.paragraph:b.id;
      if(lastItem!==item){if(lastItem)result+='</li>';result+='<li'+(list==='ol'&&b.word?.list?' value="'+Number(b.word.list.index)+'"':'')+'>';lastItem=item}
      result+=blockHtml(s,b,true);
    }
    else result+=blockHtml(s,b);
  }
  closeTable();
  return result;
}

/** The HTML is the editable view; the immutable block sequence feeds the model and media resolver. */
export function knowledgeBody(html:string,original:Source,previous:Source|undefined) {
  expect(typeof html==='string'&&html.length<=1_200_000,422,'知识正文超过上限');
  const byId=new Map<string,KnowledgeBlock>(),assets=new Map<string,string>();
  const originalByText=new Map<string,KnowledgeBlock|null>();
  const originalById=new Map(original.blocks.map(b=>[b.id,b]));
  for(const b of original.blocks) {
    const key=b.kind+'\n'+b.text;
    originalByText.set(key,originalByText.has(key)?null:b);
  }
  for(const s of [original,previous])if(s)for(const b of s.blocks){
    byId.set(b.id,b);
    if(b.assetId&&!assets.has(b.assetId))assets.set(b.assetId,b.assetOriginId||s.id);
    if(b.posterAssetId&&!assets.has(b.posterAssetId))assets.set(b.posterAssetId,s.id);
  }
  let sequence=Math.max(0,...[...byId.keys()].map(id=>/^b\d+$/.test(id)?Number(id.slice(1)):0));
  const allocated=new Set<string>(),used=new Set<string>();
  const allocate=(key:string)=>{if(key&&byId.has(key)&&!allocated.has(key)){allocated.add(key);return key}const id='b'+(++sequence);allocated.add(id);return id};
  const blocks:KnowledgeBlock[]=[];
  type Position={id?:string,kind?:Block['kind'],list?:{ordered:boolean},word?:Block['word']};
  let pending='',active:Position={};
  function add(label:string,kind:Block['kind'],ctx:Position,extra:Partial<Block>={}){
    let text=label.replace(/\s+/gu,' ').trim();if(!text)return;
    expect(blocks.length<4000&&text.length<=20000,422,'正文块数或段落长度超过上限');
    const id=ctx.id&&!used.has(ctx.id)?ctx.id:allocate('');used.add(id);
    const old=byId.get(id);
    const marker=old&&ctx.list?listMarker(old):'';
    if(marker&&old&&old.text===marker+' '+text)text=old.text;
    const word=ctx.word||old?.word;
    const origin=old?.sourceAnchor || (originalById.has(id)&&!old?.authored?{importId:original.id,blockId:id}:null);
    const match=originalByText.get(kind+'\n'+text);
    const anchor=origin || (match?{importId:original.id,blockId:match.id}:null);
    const altered=anchor&&originalById.get(anchor.blockId)?.text!==text;
    blocks.push({id,kind,text,...(anchor&&{sourceAnchor:anchor}),...((!anchor||altered)&&{authored:true}),
      ...(word&&{word}),...(ctx.list&&{list:ctx.list}),...extra});
  }
  function flush(){add(pending,active.kind||'paragraph',active);pending=''}
  let tableNo=0;
  type Cell={table:number,row:number,column:number,span:number};
  type Layout={ordered?:boolean,table?:{id:number,row:number,column:number},cell?:Cell};
  let paragraph=0;
  function visit(n:any,depth:number,pos:Position,layout:Layout):string{
    expect(depth<100,422,'正文嵌套过深');
    if(n.nodeName==='#text'){if(active!==pos){flush();active=pos}pending+=n.value;return esc(n.value)}
    let tag=n.tagName||'';
    if(ignored.has(tag)||['#comment','#documentType'].includes(n.nodeName))return '';
    let src=cleanUrl(attr(n,'src')),href=cleanUrl(attr(n,'href'));
    let asset=attr(n,'data-kb-asset');
    if(asset&&!assets.has(asset))asset='';
    if(asset&&['img','video'].includes(tag))src=mediaPath(assets.get(asset)!,asset);
    if(tag==='iframe'){if(!src||!isHostedVideo(new URL(src)))return '';tag='a';href=src}
    if(tag==='span'&&attr(n,'data-kb-kind')){
      const old=byId.get(attr(n,'data-kb-block'));
      if(old&&['image','video'].includes(old.kind)&&!old.url&&!old.assetId){
        flush();const id=allocate(old.id);add(old.text,old.kind,{...pos,id},{pending:true});
        return '<span data-kb-block="'+esc(id)+'" data-kb-kind="'+old.kind+'">'+esc(old.text)+'（素材待补充）</span>';
      }
    }
    if(tag==='video'&&!src){const source=n.childNodes?.find((child:any)=>child.tagName==='source');if(source)src=cleanUrl(attr(source,'src'))}
    if(tag==='img'||tag==='video'||tag==='a'&&href){
      flush();
      const id=allocate(attr(n,'data-kb-block')),old=byId.get(id),label=attr(n,'alt')||attr(n,'title')||(tag==='a'?allText(n):'')||old?.text||(tag==='img'?'原文图片':'原文视频');
      const marker=' data-kb-block="'+id+'"',kind=tag==='img'?'image':tag==='a'?'link':'video';
      const coverId=old?.posterAssetId;
      const publicCover=cleanUrl(attr(n,'poster')||attr(n,'data-kb-poster')||old?.posterUrl||'');
      const cover=coverId&&assets.has(coverId)?mediaPath(assets.get(coverId)!,coverId):publicCover;
      const coverRef=coverId?{posterAssetId:coverId}:publicCover?{posterUrl:publicCover}:{};
      if(tag==='a'){
        const video=!!sourceMediaItem({id,kind:'link',text:label,url:href})?.kind?.startsWith('video');
        const nested=n.childNodes?.some((x:any)=>x.tagName==='img');
        const inside=nested?n.childNodes.map((x:any)=>visit(x,depth+1,pos,layout)).join(''):esc(label);
        flush();add(label,'link',{...pos,id},{url:href,...(video&&coverRef)});
        return '<a'+marker+' href="'+esc(href)+'"'+(video?' data-kb-video="'+esc(href)+'"'+(cover?' data-kb-poster="'+esc(cover)+'"':''):'')+'>'+inside+'</a>';
      }
      if(!src)return '';
      add(label,kind as Block['kind'],{...pos,id},{...(asset?{assetId:asset,assetOriginId:assets.get(asset)}:{url:src,pending:true}),...(tag==='video'&&coverRef)});
      return '<'+tag+marker+(asset?' data-kb-asset="'+esc(asset)+'"':'')+(tag==='video'&&cover?' poster="'+esc(cover)+'"':'')+' src="'+esc(src)+'" '+(tag==='img'?'alt':'controls title')+'="'+esc(label)+'">'+(tag==='video'?'</video>':'');
    }
    if(tag==='br'||tag==='hr'){flush();return '<'+tag+'>'}
    if(tag==='table')layout={...layout,table:{id:++tableNo,row:0,column:0},cell:undefined};
    if(tag==='tr'&&layout.table){layout.table.row++;layout.table.column=0}
    const cellTag=tag==='td'||tag==='th';let attrib='';
    if(tag==='li'&&/^-?\d{1,6}$/.test(attr(n,'value')))attrib+=' value="'+Number(attr(n,'value'))+'"';
    if(tag==='ol'&&/^\d{1,6}$/.test(attr(n,'start')))attrib+=' start="'+Number(attr(n,'start'))+'"';
    if(cellTag){const span=amount(attr(n,'colspan')),t=layout.table;if(span>1)attrib+=' colspan="'+span+'"';const rowspan=amount(attr(n,'rowspan'));if(rowspan>1)attrib+=' rowspan="'+rowspan+'"';
      if(t){layout={...layout,cell:{table:t.id,row:t.row,column:t.column+1,span}};t.column+=span}}
    if(tag==='ul'||tag==='ol')layout={...layout,ordered:tag==='ol'};
    const boundary=/^(p|div|h[1-6]|blockquote|li|td|th|pre|figcaption)$/.test(tag);
    if(boundary){
      flush();const id=allocate(attr(n,'data-kb-block'));
      attrib+=' data-kb-block="'+id+'"';
      const old=byId.get(id);const idx=++paragraph;
      pos={id,kind:/^h[1-6]$/.test(tag)?'heading':'paragraph',
        word:{...old?.word,paragraph:old?.word?.paragraph||idx,cell:layout.cell,headingLevel:/^h[1-6]$/.test(tag)?Number(tag[1]):undefined},
        ...(layout.ordered!==undefined&&{list:{ordered:layout.ordered}})};
    }
    const children=(n.childNodes||[]).map((c:any)=>visit(c,depth+1,pos,layout)).join('');
    if(boundary){flush();if(pos.id&&!used.has(pos.id))attrib=attrib.replace(' data-kb-block="'+pos.id+'"','')}
    return allowed.has(tag)&&tag!=='a'?'<'+tag+attrib+'>'+children+'</'+tag+'>':children;
  }
  const tree=parseFragment(html);
  const body=visit(tree,0,{},{});flush();
  expect(blocks.length>0,422,'请填写知识正文');
  return {body,blocks};
}
function allText(n:any):string {
  const stack=[n],result:string[]=[];
  while(stack.length){const p=stack.pop();if(p.nodeName==='#text')result.push(p.value);else if(!ignored.has(p.tagName))for(let i=(p.childNodes?.length||0)-1;i>=0;i--)stack.push(p.childNodes[i])}
  return result.join('').trim();
}
