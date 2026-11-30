import type { Db } from './db.ts';
import { expect } from './errors.ts';
import { inheritedTitleJoin } from './flow-title.ts';
import { releaseLanguage } from './field-guide-series.ts';
import { isGraphId, type Answer, type FlowGraph, type Step } from './graph.ts';
import { serviceCopy } from '../admin/service-links.js';

const dayMs=86400000;
const shanghaiDay=(ms:number)=>new Date(ms+8*3600000).toISOString().slice(0,10);
const sources=` FROM flow_release r JOIN flow f ON f.id=r.flow_id
  JOIN review v ON v.id=r.review_id AND v.state='published'
  ${inheritedTitleJoin('r')} WHERE v.tenant_key=$1`;

// Withdrawn and replaced releases remain analyzable by an authorized editor.
export async function pathCatalog(db:Db,tenant:string) {
  const {rows}=await db.query(`SELECT f.id,r.id AS release,r.created_at AS created,
    (f.active_release_id=r.id AND NOT f.disabled AND r.withdrawn_at IS NULL) IS TRUE AS active,
    COALESCE(n.title,r.summary->>'title',r.graph->>'title') AS title,r.summary->'seriesCodes' AS series,
    r.summary->>'language' AS language,r.graph->>'language' AS "graphLanguage",
    row_number() OVER(PARTITION BY f.id ORDER BY r.created_at,r.id)::integer AS version
    `+sources+' ORDER BY title,f.id,active DESC,created DESC,r.id',[tenant]);
  type Article={id:string;title:string;series:string[];language:string;versions:{id:string;label:string;active:boolean;createdAt:string}[]};
  const byId=new Map<string,Article>();
  // Group first, then rank by current release; titles can change across versions.
  const ranked=rows.sort((a,b)=>Number(b.active)-Number(a.active) || +new Date(b.created)-+new Date(a.created));
  for(const r of ranked) {
    let article=byId.get(r.id);
    if(!article) {
      article={id:r.id,title:r.title,series:r.series??[],language:releaseLanguage(r,{language:r.graphLanguage}),versions:[]};
      byId.set(r.id,article);
    }
    article.versions.push({id:r.release,label:'V'+r.version+(r.active?' · 当前发布':''),active:r.active,createdAt:new Date(r.created).toISOString()});
  }
  return {articles:[...byId.values()].sort((a,b)=>a.title.localeCompare(b.title))};
}

function selectedPath(input:string|null,graph:FlowGraph):Answer[] {
  if(!input) return [];
  let path;
  try {path=JSON.parse(input);} catch {expect(false,422,'路径筛选无效');}
  expect(Array.isArray(path) && path.length<=graph.steps.length,422,'路径筛选无效');
  const steps=new Map(graph.steps.map(s=>[s.id,s]));
  let priorTarget:string|undefined;
  return path.map((edge:any)=>{
    expect(edge && isGraphId(edge.stepId) && isGraphId(edge.actionId) && (!priorTarget || edge.stepId===priorTarget),422,'路径筛选无效');
    const action=steps.get(edge.stepId)?.actions.find(a=>a.id===edge.actionId);
    expect(action?.target && steps.has(action.target),422,'所选路径不属于此版本');
    priorTarget=action.target;
    return {stepId:edge.stepId,actionId:edge.actionId};
  });
}

const period=` FROM flow_event WHERE flow_id=$1 AND release_id=$2 AND attempt_id IS NOT NULL
  AND event_time >= ($3::date::timestamp AT TIME ZONE 'Asia/Shanghai')
  AND event_time < (($4::date+1)::timestamp AT TIME ZONE 'Asia/Shanghai')`;
const base='base AS (SELECT *'+period+')';
const nextView=(v:string,c:string)=>`${v}.name='step_view' AND ${v}.attempt_id=${c}.attempt_id
  AND ${v}.seq>${c}.seq AND ${v}.via_event_id=${c}.event_id AND ${v}.answers=
    ${c}.answers || jsonb_build_array(jsonb_build_object('stepId',${c}.step_id,'actionId',${c}.action_id))`;

// The recursive cohort follows a specific selected button at each fork, including
// confirmed delivery. Equal target IDs after different buttons must stay separate.
const breakdown=`WITH RECURSIVE ${base.replace(' AS (',' AS NOT MATERIALIZED (')},
  reached AS (SELECT DISTINCT ON(attempt_id,step_id) attempt_id,step_id,seq,answers FROM base
    WHERE name='step_view' ORDER BY attempt_id,step_id,seq),
  walk(depth,attempt_id,step_id,seq,answers) AS (
    SELECT 0,r.attempt_id,r.step_id,r.seq,r.answers FROM reached r WHERE r.step_id=$5::jsonb->0->>'stepId'
    UNION ALL SELECT w.depth+1,v.attempt_id,v.step_id,v.seq,v.answers FROM walk w
    JOIN LATERAL (SELECT c.* FROM base c WHERE c.attempt_id=w.attempt_id AND c.step_id=w.step_id
      AND c.name='action_click' AND c.seq>w.seq AND (w.depth=0 OR c.answers=w.answers) ORDER BY c.seq LIMIT 1) c ON true
    JOIN LATERAL (SELECT v.* FROM base v WHERE ${nextView('v','c')} ORDER BY v.seq LIMIT 1) v ON true
    WHERE w.depth<jsonb_array_length($5::jsonb) AND c.step_id=$5::jsonb->w.depth->>'stepId'
      AND c.action_id=$5::jsonb->w.depth->>'actionId'),
  cohort AS (SELECT r.* FROM reached r WHERE jsonb_array_length($5::jsonb)=0
    UNION ALL SELECT attempt_id,step_id,seq,answers FROM walk WHERE depth>0 AND depth=jsonb_array_length($5::jsonb)),
  choices AS (SELECT c.*,row_number() OVER(PARTITION BY c.attempt_id,c.step_id ORDER BY c.seq) AS choice FROM base c
    JOIN cohort r ON c.attempt_id=r.attempt_id AND c.step_id=r.step_id AND c.seq>r.seq
    WHERE c.name='action_click' AND (jsonb_array_length($5::jsonb)=0 OR c.answers=r.answers)),
  arrivals AS (SELECT DISTINCT c.event_id FROM choices c JOIN base v ON ${nextView('v','c')} WHERE c.choice=1),
  raw_clicks AS (SELECT step_id,action_id,count(*)::int AS clicks FROM base WHERE name='action_click'
      AND jsonb_array_length($5::jsonb)=0 GROUP BY 1,2
    UNION ALL SELECT step_id,action_id,count(*)::int FROM choices WHERE jsonb_array_length($5::jsonb)>0 GROUP BY 1,2),
  by_button AS (SELECT c.step_id,c.action_id,count(*) FILTER(WHERE c.choice=1)::int AS first,
    count(DISTINCT c.attempt_id)::int AS attempts,count(a.event_id)::int AS arrived FROM choices c
    LEFT JOIN arrivals a ON a.event_id=c.event_id GROUP BY 1,2)
  SELECT step_id,NULL::text AS action_id,count(*)::int AS reached,0 AS first,0 AS attempts,0 AS clicks,0 AS arrived
    FROM cohort GROUP BY step_id
  UNION ALL SELECT r.step_id,r.action_id,0,coalesce(b.first,0),coalesce(b.attempts,0),r.clicks,coalesce(b.arrived,0)
    FROM raw_clicks r LEFT JOIN by_button b USING(step_id,action_id)`;

const navLabels:Record<string,string>={back:'返回上一步',restart:'重新开始',home:'返回首页',history:'回看历史步骤',browser:'浏览器前进或后退',external:'打开外部链接'};
function topology(graph:FlowGraph,observed:Map<string,Set<string>>) {
  const nodes=new Map(graph.steps.map(s=>[s.id,s]));
  const text=serviceCopy(graph);
  function present(s:Step) {
    const actions=s.actions.map(a=>({id:a.id,label:a.label,type:a.type,target:a.target??null,
      targetKind:a.target ? nodes.get(a.target)?.kind??null : a.type}));
    for(const type of ['ticket','store'] as const) {
      const id='service-'+type;
      if((s.kind==='stop' && !s.customButtons && !s.actions.length) || observed.get(s.id)?.has(id))
        actions.push({id,label:text[type],type,target:null,targetKind:type});
    }
    return {id:s.id,title:s.title,kind:s.kind,analyticsOutcome:s.analyticsOutcome??null,actions};
  }
  return [...nodes.values()].sort((a,b)=>Number(b.id===graph.entry)-Number(a.id===graph.entry)).map(present);
}

export async function pathReport(db:Db,tenant:string,query:URLSearchParams,now=Date.now()) {
  const days=Number(query.get('days')??30),flow=query.get('flowId'),release=query.get('releaseId');
  expect([7,30,90].includes(days) && isGraphId(flow) && isGraphId(release),422,'请选择已发布文章、版本及统计周期');
  const from=shanghaiDay(now-(days-1)*dayMs),to=shanghaiDay(now);
  return db.tx(async tx=>{
    await tx.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ');
    const {rows:[r]}=await tx.query('SELECT r.graph,r.summary,COALESCE(n.title,r.summary->>\'title\',r.graph->>\'title\') AS title'+sources+' AND f.id=$2 AND r.id=$3',[tenant,flow,release]);
    expect(r,404,'未找到可分析的发布版本');
    const graph:FlowGraph=r.graph,path=selectedPath(query.get('path'),graph),params=[flow,release,from,to];
    const {rows:[totals]}=await tx.query<{opens:number;starts:number;clicksTotal:number;completed:number;unsuccessful:number}>(`WITH ${base},terminal AS (
        SELECT b.* FROM base b WHERE b.outcome IS NOT NULL AND NOT EXISTS (
          SELECT FROM flow_event older WHERE older.flow_id=b.flow_id AND older.release_id=b.release_id
            AND older.attempt_id=b.attempt_id AND older.outcome IS NOT NULL AND older.seq<b.seq))
      SELECT count(*) FILTER(WHERE name='flow_open')::int AS opens,
        count(DISTINCT attempt_id) FILTER(WHERE name='flow_start')::int AS starts,
        count(*) FILTER(WHERE name='action_click')::int AS "clicksTotal",
        (SELECT count(*)::int FROM terminal WHERE outcome='completed') AS completed,
        (SELECT count(*)::int FROM terminal WHERE outcome='unsuccessful') AS unsuccessful FROM base`,params);
    const {rows:nav}=await tx.query<{stepId:string;actionId:string;clicks:number;attempts:number}>(`WITH ${base} SELECT step_id AS "stepId",action_id AS "actionId",
      count(*)::int AS clicks,count(DISTINCT attempt_id)::int AS attempts FROM base WHERE name='nav_click' GROUP BY 1,2 ORDER BY 1,2`,params);
    const {rows}=await tx.query(breakdown,[...params,JSON.stringify(path)]);
    const observed=new Map<string,Set<string>>();
    for(const row of rows) if(row.action_id) {
      if(!observed.has(row.step_id)) observed.set(row.step_id,new Set());
      observed.get(row.step_id)!.add(row.action_id);
    }
    const steps=topology(graph,observed);
    type Button={first:number;attempts:number;clicks:number;arrived:number|null};
    const counts:Record<string,{reached:number;miss:number;actions:Record<string,Button>}>=Object.create(null);
    for(const s of steps) {
      const actions:Record<string,Button>=Object.create(null);
      for(const a of s.actions) actions[a.id]={first:0,attempts:0,clicks:0,arrived:a.target ? 0 : null};
      counts[s.id]={reached:0,miss:0,actions};
    }
    for(const row of rows) {
      const s=counts[row.step_id];
      if(!s) continue;
      if(!row.action_id) s.reached=row.reached;
      else if(s.actions[row.action_id]) {
        const a=s.actions[row.action_id];
        a.first=row.first;a.attempts=row.attempts;a.clicks=row.clicks;
        if(a.arrived!==null) a.arrived=row.arrived;
      }
    }
    for(const s of Object.values(counts)) s.miss=s.reached-Object.values(s.actions).reduce((n,a)=>n+a.first,0);
    return {article:{id:flow,title:r.title,entry:graph.entry,series:r.summary.seriesCodes??[],language:releaseLanguage(r.summary,graph),steps},
      stats:{...totals,steps:counts,nav:nav.map(n=>({...n,label:navLabels[n.actionId]}))},from,to,timezone:'Asia/Shanghai'};
  });
}
