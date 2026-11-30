import { createHash } from 'node:crypto';
import type { Db } from './db.ts';
import { expect } from './errors.ts';
import { resolveStep, type FlowGraph, type OwnerView } from './graph.ts';

const DAY = 86400000;
const KEEP_DAYS = 90;
const names = new Set(['flow_open','flow_start','step_view','action_click','resolved']);
const navigation = new Set(['back','restart','home','history','browser','external']);
const uuid = (v:unknown):v is string => typeof v==='string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(v);
const key = (v:unknown):v is string => typeof v==='string' && /^[A-Za-z0-9_.-]{1,128}$/.test(v);
const shanghaiDay = (ms:number) => new Date(ms+8*3600000).toISOString().slice(0,10);
const dateOnly = (v:unknown):v is string => typeof v==='string' && /^\d{4}-\d\d-\d\d$/.test(v) &&
  Number.isFinite(Date.parse(v+'T00:00:00Z')) && new Date(v+'T00:00:00Z').toISOString().startsWith(v+'T');

type Release = {flowId:string; graph:FlowGraph};
type Context = {
  clientKey:string;
  excluded?:boolean;
  loadRelease:(id:string)=>Promise<Release>;
  resolve?:(graph:FlowGraph,answers:unknown)=>Promise<OwnerView>;
};
type Row = {
  event_id:string; name:string; time:string; flow_id:string; release_id:string;
  step_id:string|null; action_id:string|null; visitor_id:string|null; session_id:string;
  attempt_id:string|null; seq:number|null; answers:unknown; via_event_id:string|null;
  view_kind:string|null; outcome:'completed'|'unsuccessful'|null
};

function parseRow(e:any,now:number):Row {
  const measured=e?.attempt_id!=null;
  expect(e && typeof e==='object' && uuid(e.event_id) && (names.has(e.name) || (measured && e.name==='nav_click')) &&
    uuid(e.session_id) && (e.visitor_id==null || uuid(e.visitor_id)),422,'事件名称或匿名标识无效');
  expect(key(e.flow_id) && key(e.release_id),422,'流程或发布标识无效');
  expect(typeof e.time==='string' && /^\d{4}-\d\d-\d\dT.*(?:Z|[+-]\d\d:\d\d)$/.test(e.time),422,'事件时间须带时区');
  const ms=Date.parse(e.time);
  const oldest=Date.parse(shanghaiDay(now-(KEEP_DAYS-1)*DAY)+'T00:00:00+08:00');
  expect(ms>=oldest && ms<=now+300000,422,'事件时间超出保留窗口');
  const onFlow=e.name==='flow_open' || e.name==='flow_start';
  expect(onFlow ? e.step_id==null : key(e.step_id),422,'事件的步骤标识无效');
  expect(e.name==='action_click' ? key(e.action_id) : e.name==='nav_click' ? navigation.has(e.action_id) : e.action_id==null,422,'事件的按钮标识无效');
  if(measured) {
    expect(uuid(e.attempt_id) && Number.isSafeInteger(e.seq) && e.seq>0 && e.seq<=2147483647,422,'排障次数或事件序号无效');
    expect(onFlow || Array.isArray(e.answers),422,'步骤事件需要提供实际答案路径');
    expect(e.name!=='step_view' || ['step','stop','resolved','complete'].includes(e.view_kind),422,'请提供实际展示的步骤类型');
    expect(e.via_event_id==null || (e.name==='step_view' && uuid(e.via_event_id) && e.answers.length),422,'后续到达缺少有效的选择来源');
  } else expect(e.seq==null && e.via_event_id==null,422,'事件序号需要排障标识');
  return {event_id:e.event_id,name:e.name,time:new Date(ms).toISOString(),flow_id:e.flow_id,release_id:e.release_id,
    step_id:e.step_id??null,action_id:e.action_id??null,visitor_id:e.visitor_id??null,session_id:e.session_id,
    attempt_id:e.attempt_id??null,seq:e.seq??null,answers:measured && !onFlow ? e.answers : null,via_event_id:e.via_event_id??null,
    view_kind:measured && e.name==='step_view' ? e.view_kind : null,outcome:null};
}

async function takeBudget(db:Db,clientKey:string,amount:number) {
  expect(typeof clientKey==='string' && clientKey.length>0,503,'事件来源不可用');
  const digest=createHash('sha256').update(clientKey).digest('hex');
  const result=await db.query(`INSERT INTO event_budget(source_digest,minute,events)
    VALUES ($1,date_trunc('minute',now()),$2)
    ON CONFLICT(source_digest,minute) DO UPDATE SET events=event_budget.events+excluded.events
    WHERE event_budget.events+excluded.events<=600 RETURNING events`,[digest,amount]);
  expect(result.rows.length,429,'事件上报频率过高');
}

export async function pruneEvents(db:Db) {
  await db.query("DELETE FROM event_budget WHERE minute<now()-interval '5 minutes'");
  await db.query(`DELETE FROM flow_event WHERE event_time <
    (date_trunc('day', now() AT TIME ZONE 'Asia/Shanghai') - interval '89 days') AT TIME ZONE 'Asia/Shanghai'`);
}

export async function ingestEvents(db:Db,input:any,context:Context) {
  expect(Array.isArray(input?.events) && input.events.length>0 && input.events.length<=50,422,'每批事件数应在 1 到 50 之间');
  expect(input.traffic===undefined || ['public','preview','review','test','internal'].includes(input.traffic),422,'流量分类无效');
  const events:unknown[]=input.events;
  if (context.excluded || (input.traffic && input.traffic!=='public')) return {accepted:0,duplicates:0,excluded:events.length};
  await takeBudget(db,context.clientKey,events.length);
  const now=Date.now();
  const releases=new Map<string,Release>();
  const views=new Map<string,OwnerView>();
  const rows:Row[]=[];
  for (const raw of input.events) {
    const e=parseRow(raw,now);
    let release=releases.get(e.release_id);
    if (!release) {
      release=await context.loadRelease(e.release_id);
      releases.set(e.release_id,release);
    }
    expect(e.flow_id===release.flowId,422,'事件与发布版本不匹配');
    if (e.step_id) {
      const answers=raw.answers ?? [];
      const pathKey=JSON.stringify([e.release_id,answers]);
      let view=views.get(pathKey);
      if (!view) {
        view=context.resolve ? await context.resolve(release.graph,answers) : resolveStep(release.graph,answers);
        views.set(pathKey,view);
      }
      expect(view.acceptedAnswers===undefined,422,'历史路径已暂停，请截断答案后重新上报');
      expect(view.stepId===e.step_id && view.kind!=='ticket' && view.kind!=='store',422,'步骤与已确认路径不匹配');
      if(e.name==='step_view' && e.attempt_id) {
        expect(e.view_kind===view.kind,422,'事件与实际发布页类型不匹配');
        if(view.kind==='complete' || view.kind==='resolved') e.outcome='completed';
        else if(view.analyticsOutcome==='unsuccessful') e.outcome='unsuccessful';
      }
      if (e.name==='resolved') expect(view.kind==='resolved',422,'未达到该版本的核准结束条件');
      if (e.name==='action_click') expect(view.actions.some(a=>a.id===e.action_id),422,'按钮与当前步骤不匹配');
    }
    rows.push(e);
  }
  const result=await db.query(`INSERT INTO flow_event(event_id,event_time,name,flow_id,release_id,step_id,action_id,visitor_id,session_id,
      attempt_id,seq,answers,via_event_id,view_kind,outcome)
    SELECT event_id,time,name,flow_id,release_id,step_id,action_id,visitor_id,session_id,
      attempt_id,seq,answers,via_event_id,view_kind,outcome
    FROM jsonb_to_recordset($1::jsonb) AS item(event_id uuid,time timestamptz,name text,flow_id text,release_id text,
      step_id text,action_id text,visitor_id uuid,session_id uuid,
      attempt_id uuid,seq integer,answers jsonb,via_event_id uuid,view_kind text,outcome text)
    ON CONFLICT(event_id) DO NOTHING RETURNING event_id`,[JSON.stringify(rows)]);
  return {accepted:result.rows.length,duplicates:rows.length-result.rows.length,excluded:0};
}

export async function report(db:Db,input:{from:string;to:string;flowId?:string;releaseId?:string}) {
  expect(input && dateOnly(input.from) && dateOnly(input.to),422,'日期须为 YYYY-MM-DD');
  const now=Date.now();
  expect(input.from<=input.to && input.from>=shanghaiDay(now-(KEEP_DAYS-1)*DAY) && input.to<=shanghaiDay(now),422,'请选择最近 90 个上海自然日内的区间');
  expect((input.flowId==null || key(input.flowId)) && (input.releaseId==null || key(input.releaseId)),422,'无效的流程或发布版本');
  const params=[input.from,input.to,input.flowId??null,input.releaseId??null];
  const base=`WITH base AS (SELECT * FROM flow_event
    WHERE event_time >= ($1::date::timestamp AT TIME ZONE 'Asia/Shanghai')
      AND event_time < (($2::date+1)::timestamp AT TIME ZONE 'Asia/Shanghai')
      AND ($3::text IS NULL OR flow_id=$3) AND ($4::text IS NULL OR release_id=$4))`;
  return db.tx(async tx=>{
    // One snapshot for totals, step views and button intersections under concurrent ingestion.
    await tx.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ');
    const {rows:[summary]}=await tx.query(base+` SELECT
      count(*) FILTER(WHERE name='flow_open')::int opens,
      count(DISTINCT visitor_id) FILTER(WHERE name='flow_open')::int open_visitors,
      count(DISTINCT visitor_id) FILTER(WHERE name='flow_start')::int start_visitors,
      count(DISTINCT session_id) FILTER(WHERE name='resolved')::int resolved_sessions,
      count(DISTINCT session_id) FILTER(WHERE visitor_id IS NULL)::int session_only_sessions,
      count(DISTINCT session_id) FILTER(WHERE visitor_id IS NULL AND name='flow_open')::int session_only_opens,
      count(DISTINCT session_id) FILTER(WHERE visitor_id IS NULL AND name='flow_start')::int session_only_starts,
      max(received_at) last_received_at FROM base`,params);
    const {rows:steps}=await tx.query(base+` SELECT flow_id, release_id, step_id, count(*)::int views,
      count(DISTINCT visitor_id)::int reached_visitors,
      count(DISTINCT session_id) FILTER(WHERE visitor_id IS NULL)::int session_only_reached
      FROM base WHERE name='step_view' GROUP BY flow_id,release_id,step_id ORDER BY 1,2,3`,params);
    const {rows:buttons}=await tx.query(base+`,
      reached AS (SELECT DISTINCT flow_id,release_id,step_id,visitor_id FROM base WHERE name='step_view' AND visitor_id IS NOT NULL),
      denominators AS (SELECT flow_id,release_id,step_id,count(*)::int reached_visitors FROM reached GROUP BY 1,2,3)
      SELECT c.flow_id,c.release_id,c.step_id,c.action_id,count(*)::int clicks,
        count(DISTINCT c.visitor_id)::int click_visitors,count(DISTINCT r.visitor_id)::int reached_and_clicked,
        coalesce(d.reached_visitors,0) reached_visitors,
        count(DISTINCT r.visitor_id)::float8/nullif(d.reached_visitors,0) click_rate,
        count(DISTINCT c.session_id) FILTER(WHERE c.visitor_id IS NULL)::int session_only_clickers
      FROM base c LEFT JOIN reached r USING(flow_id,release_id,step_id,visitor_id)
      LEFT JOIN denominators d USING(flow_id,release_id,step_id)
      WHERE c.name='action_click' GROUP BY c.flow_id,c.release_id,c.step_id,c.action_id,d.reached_visitors
      ORDER BY 1,2,3,4`,params);
    return {from:input.from,to:input.to,timezone:'Asia/Shanghai',generated_at:new Date(now).toISOString(),
      basis:'UV 在所选日期内按匿名浏览器去重；无持久标识的会话单列。按钮点击率为到达并点击的访客数除以到达访客数。',
      summary:{...summary,start_rate:summary.open_visitors ? summary.start_visitors/summary.open_visitors : null},steps,buttons};
  });
}
