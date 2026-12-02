import {getBodyLayout,mediaKind,type BodyPart} from '../admin/body-layout.js';
import {normalizeSeriesCodes} from './field-guide-series.ts';
import {articleLocale,articleServiceText,serviceCopy,serviceHref,serviceState,type ServiceState} from '../admin/service-links.js';

export type Fact = "confirmed" | "denied" | "unknown";
export type Facts = Record<string, Fact>;
export type Evidence = { blockId: string; quote: string } | { editor: string; note: string };
type VideoCover = {posterUrl?:string;posterAssetId?:string};
export type MediaRef = VideoCover & { assetId: string; required: boolean; alt: string; kind?: "image"|"video"; sourceBlockId?:string };
/** Optional reading. A mutable page may never satisfy a required media reference. */
export type Supplement = VideoCover & { title: string; url: string; kind?:"image"|"video"|"video-page" };
export type ActionType = "continue" | "resolved" | "ticket" | "store" | "purchase";
export interface Action {
  id: string;
  label: string;
  type: ActionType;
  /** A purchase opens its product page without consuming an answer. The SKU is optional. */
  sku?: string;
  url?: string;
  target?: string;
  when?: Facts;
  sets?: Facts;
  evidence?: Evidence;
}
export interface Step {
  id: string;
  kind: "step" | "stop" | "resolved" | "complete";
  actor: "owner" | "professional";
  scope: "general" | "restricted";
  title: string;
  body: string;
  bodyLayout?: BodyPart[];
  question?: string;
  phase?: "basic" | "advanced";
  safety?: string;
  evidence?: Evidence;
  requires?: Facts;
  /** Stop if any listed condition matches. Missing facts have the value unknown. */
  stopWhen?: Facts;
  /** Technical reviewer confirms the end rule when approving this frozen graph. */
  end?: { approved: boolean; requires: Facts; evidence?: Evidence };
  media?: MediaRef[];
  /** Signed reader projection only. A required asset could not be released to the public. */
  requiredMediaUnavailable?: true;
  supplements?: Supplement[];
  /** An editor explicitly configured this footer, including intentionally removing all buttons. */
  customButtons?: boolean;
  /** Explicit, versioned business outcome for a terminal instruction. */
  analyticsOutcome?: 'unsuccessful';
  actions: Action[];
}
export interface FlowGraph {
  customTitle?: boolean;
  language?: string;
  readerService?: {stop:string; ticket:string; store:string; purchase:string; riskTitle?:string; riskBody?:string};
  seriesCodes?: string[];
  title: string;
  description: string;
  applicability: string;
  entry: string;
  service: { ticket: string; store: string;purchase?:string };
  steps: Step[];
  gaps?: string[];
}
export type SourceBlock = { id: string; text: string };
export type Answer = { stepId: string; actionId: string };
export type Issue = { code: string; message: string; stepId?: string; path?: string[]; expected?: Facts };
export interface OwnerView {
  kind: "step" | "stop" | "resolved" | "complete" | "ticket" | "store";
  stepId: string;
  title: string;
  body: string;
  bodyLayout?: BodyPart[];
  question?: string;
  safety?: string;
  phase?: string;
  professionalRisk?: true;
  actions: { id: string; type: ActionType; label: string; url?: string; sku?: string;linkState?:ServiceState }[];
  media: MediaRef[];
  supplements?: Supplement[];
  url?: string;
  linkState?:ServiceState;
  /** Keep only this many answers when a previously passed media gate becomes unavailable. */
  acceptedAnswers?: number;
  analyticsOutcome?: 'unsuccessful';
}
export function validAnalyticsOutcome(step:{kind?:unknown;analyticsOutcome?:unknown;actions?:unknown}) {
  return step.analyticsOutcome===undefined || (step.analyticsOutcome==='unsuccessful' &&
    (step.kind==='step' || step.kind==='stop') && Array.isArray(step.actions) &&
    step.actions.every(action=>action && ['purchase','ticket','store'].includes(action.type)));
}
const MAX_STEPS = 512;
const MAX_STATES = 8192;
const serviceTicket = "service-ticket";
const serviceStore = "service-store";
const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const hasText = (v: unknown): v is string => typeof v === "string" && v.trim().length > 0;
const id = (v: unknown): v is string => typeof v === "string" && /^[a-zA-Z0-9_][a-zA-Z0-9._-]{0,95}$/.test(v)
  && !["__proto__", "constructor", "prototype"].includes(v);
export { id as isGraphId };
export const isFactValue = (v: unknown): v is Fact => v === "confirmed" || v === "denied" || v === "unknown";
const member = (v: unknown, choices: readonly string[]) => typeof v === "string" && choices.includes(v);
const optionalText = (v: unknown) => v === undefined || typeof v === "string";
function safeUrl(v: unknown): boolean {
  if (!hasText(v)) return false;
  try {
    const u = new URL(v);
    return u.protocol === "https:" && !u.username && !u.password;
  } catch { return false; }
}
function buttonUrl(v: unknown): boolean {
  return typeof v === "string" && /^https:\/\//i.test(v) && safeUrl(v);
}
function safeSupplement(v: unknown): v is Supplement {
  if (!isObject(v) || !hasText(v.title) || !hasText(v.url)) return false;
  try {
    const u = new URL(v.url);
    return Object.keys(v).every(k => ["title","url","kind","posterUrl","posterAssetId"].includes(k))
      && validCover(v)
      && (v.kind===undefined || member(v.kind,["image","video","video-page"]))
      && ["https:", "http:"].includes(u.protocol) && !u.username && !u.password;
  } catch { return false; }
}
function validCover(v:VideoCover):boolean {
  return (v.posterUrl===undefined || safeUrl(v.posterUrl)) && (v.posterAssetId===undefined || id(v.posterAssetId));
}
function coverFields(ref:VideoCover,images:ReadonlySet<string>):VideoCover {
  return {...(ref.posterUrl && safeUrl(ref.posterUrl) && {posterUrl:ref.posterUrl}),
    ...(ref.posterAssetId && images.has(ref.posterAssetId) && {posterAssetId:ref.posterAssetId})};
}
export function visibleMediaFields(refs:MediaRef[],links:Supplement[]) {
  const images=new Set(refs.filter(ref=>ref.kind==="image").map(ref=>ref.assetId));
  const media=refs.map(({assetId,required,alt,kind,...poster})=>({assetId,required,alt,...(kind && {kind}),
    ...(kind==="video" && coverFields(poster,images))}));
  const supplements=links.map(ref=>({title:ref.title,url:ref.url,...(ref.kind && {kind:ref.kind}),
    ...(["video","video-page"].includes(mediaKind(ref) ?? "") && coverFields(ref,images))}));
  return {media,supplements};
}
function factsOK(value: unknown, allowUnknown: boolean): value is Facts {
  return isObject(value) && Object.entries(value).every(([key, val]) =>
    id(key) && isFactValue(val) && (allowUnknown || val !== "unknown"));
}
function validLayout(value:unknown,media:unknown,links:unknown):boolean {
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
function evidenceOK(value: unknown, blocks?: Map<string, string>): boolean {
  if (!isObject(value)) return false;
  if ("blockId" in value || "quote" in value) {
    return id(value.blockId) && hasText(value.quote)
      && (!blocks || blocks.get(value.blockId)?.includes(value.quote) === true);
  }
  return hasText(value.editor) && hasText(value.note);
}
function serviceTarget(raw:unknown) {
  const url=serviceHref(raw);
  return url?{url}:{linkState:serviceState(raw)};
}
function stop(g: FlowGraph, step: Step, showObservation = false): OwnerView {
  const copy=serviceCopy(g);
  return { kind: "stop", stepId: step.id, title:showObservation?step.title:copy.stop,
    body:showObservation?step.body:copy.stop, media: [], actions:[
      {id:serviceTicket,type:'ticket',label:copy.ticket,...serviceTarget(g.service.ticket)},
      {id:serviceStore,type:'store',label:copy.store,...serviceTarget(g.service.store)}
    ]};
}
function missing(facts: Map<string, Fact>, requires?: Facts): string[] {
  return Object.entries(requires ?? {}).filter(([k, v]) => facts.get(k) !== v).map(([k]) => k);
}
function mustStop(s: Step, facts: Map<string, Fact>): boolean {
  return Object.entries(s.stopWhen ?? {}).some(([key, value]) => (facts.get(key) ?? "unknown") === value);
}
function configuredWithoutTransition(s: Step): boolean {
  return s.customButtons===true && s.actions.every(a=>a.type==="purchase");
}
function mayEnd(s: Step | undefined, facts: Map<string, Fact>): boolean {
  return !!s && s.kind === "resolved" && s.end?.approved === true
    && !!Object.keys(s.end.requires).length && !missing(facts, s.end.requires).length
    && !missing(facts, s.requires).length && !mustStop(s, facts);
}
function withAnswers(prior: Map<string, Fact>, sets?: Facts): Map<string, Fact> {
  if (!sets) return prior;
  const next = new Map(prior);
  for (const [key, value] of Object.entries(sets)) {
    if (value === "unknown") next.delete(key);
    else next.set(key, value);
  }
  return next;
}
type Replay = Generator<readonly MediaRef[], OwnerView, ReadonlySet<string>>;
const noAssets: ReadonlySet<string> = new Set();

function* present(g: FlowGraph, steps: Map<string, Step>, s: Step, facts: Map<string, Fact>, mediaPauses: Set<string>): Replay {
  if (mustStop(s, facts) || missing(facts, s.requires).length) return stop(g, s);
  if (s.kind === "resolved" && !mayEnd(s, facts)) return stop(g, s);
  const available = s.media?.length ? yield s.media : noAssets;
  if (s.requiredMediaUnavailable || s.media?.some(m => m.required && !available.has(m.assetId))) {
    mediaPauses.add(s.id);
    return stop(g, s);
  }
  const {media,supplements}=visibleMediaFields((s.media ?? []).filter(m=>available.has(m.assetId)),s.supplements ?? []);
  const layout=s.bodyLayout ? {bodyLayout:getBodyLayout({body:s.body,bodyLayout:s.bodyLayout,media,supplements})} : {};
  const risk=s.actor==="professional" || s.scope==="restricted" ? {professionalRisk:true as const} : {};
  const legacyStop=s.kind==="stop" && !s.customButtons && !s.actions.length;
  const unfinishedProfessional=s.kind==="step" && risk.professionalRisk && !s.customButtons && !s.actions.length;
  const explicitOutcome=s.analyticsOutcome==='unsuccessful' ? {analyticsOutcome:s.analyticsOutcome} : {};
  if (legacyStop || unfinishedProfessional) return {...stop(g, s, true),...explicitOutcome,media,supplements,...layout,...risk,safety:s.safety,question:s.question,phase:s.phase};
  const actions: OwnerView["actions"] = [];
  const purchases: OwnerView["actions"] = [];
  for (const a of s.actions) {
    if (missing(facts, a.when).length) continue;
    if (a.type === "resolved" && !mayEnd(steps.get(a.target!), facts)) continue;
    const item: OwnerView["actions"][number] = { id: a.id, type: a.type, label: a.label };
    if (a.type === "ticket" || a.type === "store") Object.assign(item,serviceTarget(a.url || g.service[a.type]));
    if (a.type === "purchase") {
      Object.assign(item,serviceTarget(a.url || g.service.purchase));
      if (a.sku) item.sku = a.sku;
      purchases.push(item);
    } else actions.push(item);
  }
  if (s.kind === "step" && !actions.length && !configuredWithoutTransition(s)) return {...stop(g, s),...explicitOutcome};
  return { kind: s.kind, stepId: s.id, title: s.title, body: s.body,...layout,...risk,...explicitOutcome,
    question: s.question, safety: s.safety, phase: s.phase, actions: actions.concat(purchases),
    supplements,media
  };
}
export class PathError extends Error {
  readonly status = 422;
  constructor(message = "答案路径无效，请从本版入口重新选择。") { super(message); }
}

/** Only a frozen graph that passed preflight may be resolved. Replays from empty facts on every call. */
function* replay(g: FlowGraph, answers: unknown): Replay {
  if (!Array.isArray(answers) || answers.length > g.steps.length + 1) throw new PathError();
  const steps = new Map(g.steps.map(s => [s.id, s]));
  let s = steps.get(g.entry);
  if (!s) throw new PathError("流程入口无效。");
  let facts = new Map<string, Fact>();
  const mediaPauses = new Set<string>();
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
    const action = s.actions.find(a => a.id === ans.actionId)!;
    const next = steps.get(action.target!);
    if (!next || (action.type === "resolved") !== (next.kind === "resolved")) throw new PathError();
    if (s.kind==="step") facts = withAnswers(facts, action.sets);
    s = next;
    page = yield* present(g, steps, s, facts, mediaPauses);
  }
  return page;
}

export function resolveStep(g: FlowGraph, answers: unknown, availableAssetIds: ReadonlySet<string> = noAssets): OwnerView {
  const cursor = replay(g, answers);
  let state = cursor.next();
  while (!state.done) state = cursor.next(availableAssetIds);
  return state.value;
}

/** Each yielded batch is an admitted step on this exact path. Remember immutable objects across
 * the replay, including any failed verification, for a consistent result within this request. */
export async function resolveStepWithMedia(g: FlowGraph, answers: unknown,
    loadMedia: (refs: readonly MediaRef[]) => Promise<ReadonlySet<string>>): Promise<OwnerView> {
  const cursor = replay(g, answers);
  const checked = new Set<string>();
  const available = new Set<string>();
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

export function publicSummary(g: FlowGraph) {
  const readerService=articleServiceText(g);
  return { title: g.title, description: g.description, applicability: g.applicability,
    language:articleLocale(g),...(readerService && {readerService}),
    ...(g.seriesCodes!==undefined && {seriesCodes:normalizeSeriesCodes(g.seriesCodes)}),
    service: { ticket: serviceHref(g.service.ticket) || '', store: serviceHref(g.service.store) || '',
      ...(g.service.purchase!==undefined && {purchase:serviceHref(g.service.purchase) || ''}) } };
}
export function engineerView(g: FlowGraph, includeEvidence = true): FlowGraph {
  // Editable draft JSON can contain review notes and extraction metadata. Project known fields
  // before publishing even to authenticated members who do not have editorial privileges.
  const evidence = (e?: Evidence): Evidence | undefined => !evidenceOK(e) || !e ? undefined
    : "blockId" in e ? {blockId:e.blockId, quote:e.quote} : {editor:e.editor, note:e.note};
  return {
      ...publicSummary(g), ...(g.customTitle===true && {customTitle:true}), entry:g.entry,
    steps:g.steps.map(s => {
      const shown=visibleMediaFields(s.media ?? [],s.supplements ?? []);
      return {
        id:s.id, kind:s.kind, actor:s.actor, scope:s.scope, title:s.title, body:s.body,
        ...(s.bodyLayout && {bodyLayout:getBodyLayout(s)}),
        ...(s.customButtons && {customButtons:true}),
        ...(s.analyticsOutcome==='unsuccessful' && {analyticsOutcome:s.analyticsOutcome}),
        question:s.question, phase:s.phase, safety:s.safety, ...(includeEvidence && {evidence:evidence(s.evidence)}),
        requires:s.requires && {...s.requires}, stopWhen:s.stopWhen && {...s.stopWhen},
        end:s.end && {approved:s.end.approved, requires:{...s.end.requires}, ...(includeEvidence && {evidence:evidence(s.end.evidence)})},
        media:s.media && shown.media,
        supplements:s.supplements && shown.supplements,
        actions:s.actions.map(a => ({
          id:a.id, type:a.type, label:a.label, target:a.target,
          ...(a.type==="purchase" && {...(a.url && {url:a.url}),...(a.sku && {sku:a.sku})}),
          ...((a.type==="ticket" || a.type==="store") && a.url && {url:a.url}),
          sets:a.sets && {...a.sets}, when:a.when && {...a.when}, ...(includeEvidence && {evidence:evidence(a.evidence)})
        }))
      };
    })
  };
}

export function preflight(value: unknown, sourceBlocks?: readonly SourceBlock[],forRelease=false, playbackOnly=false): Issue[] {
  const issues: Issue[] = [];
  const add = (code: string, message: string, stepId?: string) => { issues.push({code, message, stepId}); };
  if (!isObject(value) || !Array.isArray(value.steps) || !value.steps.length || value.steps.length > MAX_STEPS) {
    return [{ code: "shape", message: "流程必须包含 1 到 512 个步骤。" }];
  }
  const blocks = sourceBlocks && new Map(sourceBlocks.map(b => [b.id, b.text]));
  const textFieldOK=playbackOnly ? optionalText : hasText;
  if (![value.title, value.description, value.applicability].every(textFieldOK) || !id(value.entry)) add("summary", "请填写流程简介、适用范围及入口。");
  if (!isObject(value.service) || ![value.service.ticket,value.service.store,value.service.purchase ?? ''].every(v=>v==='' || buttonUrl(v))) add("service", "请填写有效的 HTTPS 服务入口，未配置时可留空。");
  if (!playbackOnly && value.gaps !== undefined && (!Array.isArray(value.gaps) || value.gaps.length)) add("gap", "仍有待处理的判断缺口。");
  const stepIds = new Set<string>();
  const actionIds = new Set<string>([serviceTicket, serviceStore]);
  for (const s of value.steps) {
    if (!isObject(s) || !id(s.id)) { add("step", "步骤标识无效。"); continue; }
    const key = s.id;
    if (stepIds.has(key)) add("duplicate_step", "步骤标识重复。", key);
    stepIds.add(key);
    if (!member(s.kind, ["step","stop","resolved","complete"]) || !member(s.actor, ["owner","professional"])
        || !member(s.scope, ["general","restricted"]) || !textFieldOK(s.title) || !textFieldOK(s.body)
        || !optionalText(s.safety) || !optionalText(s.question)
        || (s.phase !== undefined && s.phase !== "basic" && s.phase !== "advanced")) add("step", "步骤类型、执行人、范围或显示字段无效。", key);
    if (!playbackOnly && !evidenceOK(s.evidence, blocks)) add("evidence", "步骤缺少可追溯的依据。", key);
    if (s.bodyLayout!==undefined && !validLayout(s.bodyLayout,s.media,s.supplements)) add("body_layout","操作说明包含无效段落或未绑定到本步骤的媒体。",key);
    if (s.requires !== undefined && !factsOK(s.requires, false)) add("requires", "前提必须指定已确认或已否认的事实。", key);
    if (s.stopWhen !== undefined && !factsOK(s.stopWhen, true)) add("stop_condition", "停止条件无效。", key);
    if (s.kind === "resolved" && (!isObject(s.end) || s.end.approved !== true
        || (!playbackOnly && !evidenceOK(s.end.evidence, blocks)) || !factsOK(s.end.requires, false)
        || !Object.keys(s.end.requires).length)) add("end", "已解决终点需要核准的结束依据和必要事实。", key);
    if (s.end !== undefined && s.kind !== "resolved") add("end", "结束规则只应位于已解决终点。", key);
    if (s.analyticsOutcome!==undefined && !validAnalyticsOutcome(s)) add('analytics_outcome','未自助成功标记仅适用于没有后续排障步骤的明确终点。',key);
    if (s.media !== undefined && (!Array.isArray(s.media) || s.media.some(m =>
      !isObject(m) || !id(m.assetId) || typeof m.required !== "boolean" || !hasText(m.alt)
      || !validCover(m) || (m.kind!==undefined && !member(m.kind,["image","video"]))
      || (m.sourceBlockId!==undefined && !id(m.sourceBlockId))))) add("media", "素材引用必须包含有效的素材编号、类型、用途和说明。", key);
    if (s.supplements !== undefined && (!Array.isArray(s.supplements) || !s.supplements.every(safeSupplement)))
      add("supplement", "补充阅读须提供标题和 HTTP(S) 网页链接。", key);
    if (s.customButtons!==undefined && typeof s.customButtons!=="boolean") add("action","步骤按钮的配置标记无效。",key);
    if (!Array.isArray(s.actions) || (!playbackOnly && s.kind === "step" && !s.customButtons && !s.actions.length) || s.actions.length > 64) {
      add("outlet", "请配置步骤按钮，每步最多支持 64 个。", key);
      continue;
    }
    for (const a of s.actions) {
      if (!isObject(a) || !id(a.id) || !hasText(a.label) || !member(a.type, ["continue","ticket","store","purchase","resolved"])) {
        add("action", "按钮类型、标识或文案无效。", key); continue;
      }
      if (actionIds.has(a.id)) add("duplicate_action", "按钮标识重复或使用了服务保留标识。", key);
      actionIds.add(a.id);
      const pointsToStep = a.type === "continue" || a.type === "resolved";
      if (a.type === "purchase" && ((a.url!==undefined && a.url!=='' && !buttonUrl(a.url)) ||
          (a.sku!==undefined && !hasText(a.sku)) || (forRelease && !serviceHref(a.url || (isObject(value.service) && value.service.purchase)))))
        add("purchase", "请为「"+a.label+"」配置有效的 HTTPS 商品链接或流程默认配件目录，并核对已填写的 SKU。", key);
      if ((a.type === "ticket" || a.type === "store") && a.url!==undefined && a.url!=="" && (!buttonUrl(a.url) || (forRelease && !serviceHref(a.url))))
        add(a.type+"_url", "按钮「"+a.label+"」的"+(a.type==="ticket"?"工单":"门店")+"地址须为实际使用的 HTTPS 链接。", key);
      if (pointsToStep ? !id(a.target) : a.target !== undefined) add("target", "按钮的目标与类型不符。", key);
      if (a.sets !== undefined) {
        if (a.type !== "continue" || s.kind!=="step") add("facts", "只有检查步骤中继续检查的答案可记录观察事实。", key);
        else if (!factsOK(a.sets, true)) add("facts", "按钮「"+a.label+"」的观察结果格式无效，请核对事实名称及其状态。", key);
      }
      if (a.when !== undefined && !factsOK(a.when, false)) add("when", "按钮准入条件无效。", key);
      if (!playbackOnly && (pointsToStep || a.sets !== undefined || a.when !== undefined || a.evidence !== undefined) && !evidenceOK(a.evidence, blocks))
        add("evidence", "分支缺少可追溯的依据。", key);
    }
  }
  // Open editorial notes and citations don't affect reachability. Report path errors
  // alongside them so the reviewer can see which prerequisite is still unresolved.
  if (issues.some(issue => issue.code !== "evidence" && issue.code !== "gap")) return issues;
  const editorialIssues = issues.length;
  const g = value as unknown as FlowGraph;
  const nodes = new Map(g.steps.map(s => [s.id, s]));
  if (!nodes.has(g.entry)) add("entry", "入口不存在。");
  for (const s of g.steps) {
    for (const a of s.actions) {
      if (!a.target) continue;
      const t = nodes.get(a.target);
      if (!t || (a.type === "resolved") !== (t.kind === "resolved")) add("target", "目标不存在或结束类型不符。", s.id);
    }
  }
  if (nodes.get(g.entry)?.kind === "resolved") add("entry", "入口不能是已解决终点。");
  // Playback checks the actual visitor's prerequisites and available media at every step.
  // Editorial completeness and exhaustive path analysis belong to authoring and model generation.
  if (playbackOnly) return issues;
  if (issues.length > editorialIssues) return issues;
  const seen = new Set<string>();
  const active = new Set<string>();
  const postorder: Step[] = [];
  function visit(s: Step) {
    if (active.has(s.id)) { add("cycle", "流程含有环路。", s.id); return; }
    if (seen.has(s.id)) return;
    seen.add(s.id); active.add(s.id);
    for (const a of s.actions) if (a.target) visit(nodes.get(a.target)!);
    active.delete(s.id); postorder.push(s);
  }
  visit(nodes.get(g.entry)!);
  for (const s of g.steps) if (!seen.has(s.id)) add("orphan", "不能从入口到达该步骤。", s.id);
  if (issues.length > editorialIssues) return issues;
  return issues.concat(validatePaths(g, nodes, postorder,forRelease));
}

// Compare only facts that may still affect a downstream gate. Independent observations can merge
// without losing a witness path or enumerating every combination of earlier button clicks.
function validatePaths(g: FlowGraph, nodes: Map<string, Step>, postorder: Step[],forRelease:boolean): Issue[] {
  const relevant = new Map<string, Set<string>>();
  for (const s of postorder) {
    const keys = new Set([...Object.keys(s.requires ?? {}), ...Object.keys(s.stopWhen ?? {}), ...Object.keys(s.end?.requires ?? {})]);
    for (const a of s.actions) {
      if (a.type === "purchase") continue;
      for (const key of Object.keys(a.when ?? {})) keys.add(key);
      if (a.target) for (const key of relevant.get(a.target)!) if (!Object.hasOwn(a.sets ?? {}, key)) keys.add(key);
    }
    relevant.set(s.id, keys);
  }
  const visited = new Map<string, Set<string>>();
  const issues: Issue[] = [];
  const reportedServices=new Set<string>();
  function checkService(s:Step,type:'ticket'|'store',action?:Action) {
    if(!forRelease) return;
    const value=action?.url || g.service[type];
    const key=action?.url ? 'button:'+action.id : 'default:'+type;
    if (serviceHref(value) || reportedServices.has(key))return;
    reportedServices.add(key);
    const label=type==='ticket'?'工单':'门店';
    const location=action?'按钮「'+action.label+'」':'停止排障时的'+label+'入口';
    issues.push({code:type+'_url',stepId:s.id,message:location+'需要实际使用的 HTTPS '+label+'地址。请核对'+(action?.url?'按钮的专属链接。':'本篇流程的默认服务入口。')});
  }
  let count = 0;
  function walk(s: Step, facts: Map<string, Fact>, path: string[]) {
    if (count > MAX_STATES || issues.length >= 32) return;
    const signature = JSON.stringify([...relevant.get(s.id)!].map(k => facts.get(k) ?? "unknown"));
    const atStep = visited.get(s.id) ?? new Set<string>();
    if (atStep.has(signature)) return;
    atStep.add(signature); visited.set(s.id, atStep);
    if (++count > MAX_STATES) {
      issues.push({code:"complexity", message:"分支状态过多，请拆分流程后重试。", stepId:s.id}); return;
    }
    const stopped=mustStop(s,facts);
    if(forRelease && (stopped || s.media?.some(m=>m.required) || (s.kind==="stop" && !s.customButtons && !s.actions.length))) {
      checkService(s,'ticket');checkService(s,'store');
    }
    if (stopped) return;
    const needed = missing(facts, s.requires);
    if (s.kind === "resolved") needed.push(...missing(facts, s.end!.requires));
    if (needed.length) {
      const conditions=[...Object.entries(s.requires ?? {}), ...Object.entries(s.end?.requires ?? {})];
      const expected=Object.fromEntries(conditions.filter(([key,value])=>facts.get(key)!==value));
      issues.push({code:"missing_fact", message:"当前路径未满足前提 " + Object.keys(expected).join("、"), stepId:s.id, path, expected});
      return;
    }
    const available = s.actions.filter(a => a.type !== "purchase" && !missing(facts, a.when).length);
    if (s.kind === "step" && !available.length && !configuredWithoutTransition(s)) {
      issues.push({code:"outlet", message:"当前条件下没有可选择的按钮，请增加安全去向。", stepId:s.id, path});
      return;
    }
    for (const a of available) {
      if(a.type==="ticket" || a.type==="store")checkService(s,a.type,a);
      if(a.target)walk(nodes.get(a.target)!, withAnswers(facts, a.sets), [...path,a.id]);
    }
  }
  walk(nodes.get(g.entry)!, new Map(), []);
  return issues;
}
