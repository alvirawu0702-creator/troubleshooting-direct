// Generated from the Melody backend owner-step interpreter.
import {getBodyLayout,mediaKind,             } from './owner/body-layout.js';

import {articleLocale,articleServiceText,serviceCopy,serviceHref,serviceState,                 } from './owner/service-links.js';

                                                      
                                         
                                                                                             
                                                            
                                                                                                                                       
/** Optional reading. A mutable page may never satisfy a required media reference. */
                                                                                                         
                                                                                   
                         
             
                
                   
                                                                                            
               
               
                  
               
               
                      
 
                       
             
                                                  
                                  
                                  
                
               
                          
                    
                               
                  
                      
                   
                                                                                    
                   
                                                                                   
                                                                    
                     
                                                                                             
                                  
                             
                                                                                                   
                          
                    
 
                            
                    
                                                                                                                   
                         
                
                      
                        
                
                                                              
                
                  
 
                                                       
                                                          
                                                                                                          
                            
                                                                       
                 
                
               
                          
                    
                  
                 
                          
                                                                                                                 
                    
                             
               
                          
                                                                                             
                           
 
const MAX_STEPS = 512;
const MAX_STATES = 8192;
const serviceTicket = "service-ticket";
const serviceStore = "service-store";
const isObject = (v         )                               =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const hasText = (v         )              => typeof v === "string" && v.trim().length > 0;
const id = (v         )              => typeof v === "string" && /^[a-zA-Z0-9_][a-zA-Z0-9._-]{0,95}$/.test(v)
  && !["__proto__", "constructor", "prototype"].includes(v);
export { id as isGraphId };
export const isFactValue = (v         )            => v === "confirmed" || v === "denied" || v === "unknown";
const member = (v         , choices                   ) => typeof v === "string" && choices.includes(v);
const optionalText = (v         ) => v === undefined || typeof v === "string";
function safeUrl(v         )          {
  if (!hasText(v)) return false;
  try {
    const u = new URL(v);
    return u.protocol === "https:" && !u.username && !u.password;
  } catch { return false; }
}
function buttonUrl(v         )          {
  return typeof v === "string" && /^https:\/\//i.test(v) && safeUrl(v);
}
function safeSupplement(v         )                  {
  if (!isObject(v) || !hasText(v.title) || !hasText(v.url)) return false;
  try {
    const u = new URL(v.url);
    return Object.keys(v).every(k => ["title","url","kind","posterUrl","posterAssetId"].includes(k))
      && validCover(v)
      && (v.kind===undefined || member(v.kind,["image","video","video-page"]))
      && ["https:", "http:"].includes(u.protocol) && !u.username && !u.password;
  } catch { return false; }
}
function validCover(v           )         {
  return (v.posterUrl===undefined || safeUrl(v.posterUrl)) && (v.posterAssetId===undefined || id(v.posterAssetId));
}
function coverFields(ref           ,images                    )            {
  return {...(ref.posterUrl && safeUrl(ref.posterUrl) && {posterUrl:ref.posterUrl}),
    ...(ref.posterAssetId && images.has(ref.posterAssetId) && {posterAssetId:ref.posterAssetId})};
}
export function visibleMediaFields(refs           ,links             ) {
  const images=new Set(refs.filter(ref=>ref.kind==="image").map(ref=>ref.assetId));
  const media=refs.map(({assetId,required,alt,kind,...poster})=>({assetId,required,alt,...(kind && {kind}),
    ...(kind==="video" && coverFields(poster,images))}));
  const supplements=links.map(ref=>({title:ref.title,url:ref.url,...(ref.kind && {kind:ref.kind}),
    ...(["video","video-page"].includes(mediaKind(ref) ?? "") && coverFields(ref,images))}));
  return {media,supplements};
}
function factsOK(value         , allowUnknown         )                 {
  return isObject(value) && Object.entries(value).every(([key, val]) =>
    id(key) && isFactValue(val) && (allowUnknown || val !== "unknown"));
}
function validLayout(value        ,media        ,links        )         {
  if(!Array.isArray(value))return false;
  const assets=new Set(Array.isArray(media)?media.filter(isObject).map(m=>m.assetId):[]);
  const urls=new Set(Array.isArray(links)?links.filter(m=>isObject(m) && mediaKind(m)).map(m=>m.url):[]);
  return value.every(part=>{
    if(!isObject(part))return false;
    switch(part.type) {
      case 'paragraph': return hasText(part.text);
      case 'list': return typeof part.ordered==='boolean' && Array.isArray(part.items) && part.items.length>0 && part.items.every(hasText);
      case 'asset': return assets.has(part.assetId) && id(part.assetId);
      case 'link': return urls.has(part.url) && hasText(part.url);
      default: return false;
    }
  });
}
function evidenceOK(value         , blocks                      )          {
  if (!isObject(value)) return false;
  if ("blockId" in value || "quote" in value) {
    return id(value.blockId) && hasText(value.quote)
      && (!blocks || blocks.get(value.blockId)?.includes(value.quote) === true);
  }
  return hasText(value.editor) && hasText(value.note);
}
function serviceTarget(raw        ) {
  const url=serviceHref(raw);
  return url?{url}:{linkState:serviceState(raw)};
}
function stop(g           , step      , showObservation = false)            {
  const copy=serviceCopy(g);
  return { kind: "stop", stepId: step.id, title:showObservation?step.title:copy.stop,
    body:showObservation?step.body:copy.stop, media: [], actions:[
      {id:serviceTicket,type:'ticket',label:copy.ticket,...serviceTarget(g.service.ticket)},
      {id:serviceStore,type:'store',label:copy.store,...serviceTarget(g.service.store)}
    ]};
}
function missing(facts                   , requires        )           {
  return Object.entries(requires ?? {}).filter(([k, v]) => facts.get(k) !== v).map(([k]) => k);
}
function mustStop(s      , facts                   )          {
  return Object.entries(s.stopWhen ?? {}).some(([key, value]) => (facts.get(key) ?? "unknown") === value);
}
function configuredWithoutTransition(s      )          {
  return s.customButtons===true && s.actions.every(a=>a.type==="purchase");
}
function mayEnd(s                  , facts                   )          {
  return !!s && s.kind === "resolved" && s.end?.approved === true
    && !!Object.keys(s.end.requires).length && !missing(facts, s.end.requires).length
    && !missing(facts, s.requires).length && !mustStop(s, facts);
}
function withAnswers(prior                   , sets        )                    {
  if (!sets) return prior;
  const next = new Map(prior);
  for (const [key, value] of Object.entries(sets)) {
    if (value === "unknown") next.delete(key);
    else next.set(key, value);
  }
  return next;
}
                                                                             
const noAssets                      = new Set();

function* present(g           , steps                   , s      , facts                   , mediaPauses             )         {
  if (mustStop(s, facts) || missing(facts, s.requires).length) return stop(g, s);
  if (s.kind === "resolved" && !mayEnd(s, facts)) return stop(g, s);
  const available = s.media?.length ? yield s.media : noAssets;
  if (s.requiredMediaUnavailable || s.media?.some(m => m.required && !available.has(m.assetId))) {
    mediaPauses.add(s.id);
    return stop(g, s);
  }
  const {media,supplements}=visibleMediaFields((s.media ?? []).filter(m=>available.has(m.assetId)),s.supplements ?? []);
  const layout=s.bodyLayout ? {bodyLayout:getBodyLayout({body:s.body,bodyLayout:s.bodyLayout,media,supplements})} : {};
  const risk=s.actor==="professional" || s.scope==="restricted" ? {professionalRisk:true         } : {};
  const legacyStop=s.kind==="stop" && !s.customButtons && !s.actions.length;
  const unfinishedProfessional=s.kind==="step" && risk.professionalRisk && !s.customButtons && !s.actions.length;
  if (legacyStop || unfinishedProfessional) return {...stop(g, s, true),media,supplements,...layout,...risk,safety:s.safety,question:s.question,phase:s.phase};
  const actions                       = [];
  const purchases                       = [];
  for (const a of s.actions) {
    if (missing(facts, a.when).length) continue;
    if (a.type === "resolved" && !mayEnd(steps.get(a.target ), facts)) continue;
    const item                               = { id: a.id, type: a.type, label: a.label };
    if (a.type === "ticket" || a.type === "store") Object.assign(item,serviceTarget(a.url || g.service[a.type]));
    if (a.type === "purchase") {
      Object.assign(item,serviceTarget(a.url || g.service.purchase));
      if (a.sku) item.sku = a.sku;
      purchases.push(item);
    } else actions.push(item);
  }
  if (s.kind === "step" && !actions.length && !configuredWithoutTransition(s)) return stop(g, s);
  return { kind: s.kind, stepId: s.id, title: s.title, body: s.body,...layout,...risk,
    question: s.question, safety: s.safety, phase: s.phase, actions: actions.concat(purchases),
    supplements,media
  };
}
export class PathError extends Error {
           status = 422;
  constructor(message = "答案路径无效，请从本版入口重新选择。") { super(message); }
}

/** Only a frozen graph that passed preflight may be resolved. Replays from empty facts on every call. */
function* replay(g           , answers         )         {
  if (!Array.isArray(answers) || answers.length > g.steps.length + 1) throw new PathError();
  const steps = new Map(g.steps.map(s => [s.id, s]));
  let s = steps.get(g.entry);
  if (!s) throw new PathError("流程入口无效。");
  let facts = new Map              ();
  const mediaPauses = new Set        ();
  let page = yield* present(g, steps, s, facts, mediaPauses);
  for (const [index, ans] of answers.entries()) {
    if (!isObject(ans) || Object.keys(ans).some(k => !["stepId", "actionId"].includes(k))
        || ans.stepId !== s.id || !id(ans.actionId)) throw new PathError();
    const visible = page.actions.find(a => a.id === ans.actionId);
    if (!visible) {
      // A saved session on an older release may end at a service shortcut which
      // used to replace this entire professional step. Resume at its instructions.
      if (s.actor==="professional" && page.professionalRisk && index===answers.length-1 && (ans.actionId===serviceTicket || ans.actionId===serviceStore))
        return {...page,acceptedAnswers:index};
      if (page.kind === "stop" && mediaPauses.has(s.id)) {
        // Verify the historical path against the same frozen graph without I/O. A valid old
        // path pauses at its earliest failed dependency. Invalid answers still return 422.
        const declared = new Set(g.steps.flatMap(n => n.media?.map(m => m.assetId) ?? []));
        const historical={...g,steps:g.steps.map(step=>step.requiredMediaUnavailable ? {...step,requiredMediaUnavailable:undefined} : step)};
        resolveStep(historical, answers, declared);
        return {...page, acceptedAnswers:index};
      }
      throw new PathError();
    }
    if (visible.type === "purchase") throw new PathError("购买链接不会改变排障进度。");
    if (visible.type === "ticket" || visible.type === "store") {
      page = { kind: visible.type, stepId: s.id, title: visible.label, body: "", url: visible.url,
        ...(visible.linkState && {linkState:visible.linkState}),actions: [], media: [] };
      continue;
    }
    const action = s.actions.find(a => a.id === ans.actionId) ;
    const next = steps.get(action.target );
    if (!next || (action.type === "resolved") !== (next.kind === "resolved")) throw new PathError();
    if (s.kind==="step") facts = withAnswers(facts, action.sets);
    s = next;
    page = yield* present(g, steps, s, facts, mediaPauses);
  }
  return page;
}

export function resolveStep(g           , answers         , availableAssetIds                      = noAssets)            {
  const cursor = replay(g, answers);
  let state = cursor.next();
  while (!state.done) state = cursor.next(availableAssetIds);
  return state.value;
}

/** Each yielded batch is an admitted step on this exact path. Remember immutable objects across
 * the replay, including any failed verification, for a consistent result within this request. */
export async function resolveStepWithMedia(g           , answers         ,
    loadMedia                                                             )                     {
  const cursor = replay(g, answers);
  const checked = new Set        ();
  const available = new Set        ();
  let state = cursor.next();
  while (!state.done) {
    const pending = state.value.filter(m => !checked.has(m.assetId));
    if (pending.length) {
      const verified = await loadMedia(pending);
      for (const ref of pending) {
        checked.add(ref.assetId);
        if (verified.has(ref.assetId)) available.add(ref.assetId);
      }
    }
    state = cursor.next(available);
  }
  return state.value;
}

