import {inheritedTitleJoin} from './flow-title.ts';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { setTimeout as pause } from 'node:timers/promises';
import type { Db } from './db.ts';
import { NotificationError, runOne } from './jobs.ts';
import type { Handler } from './jobs.ts';
import { pruneEvents } from './analytics.ts';
import { publish } from './flows.ts';
import { runIntakeJob } from './intake.ts';
import { expect } from './errors.ts';

async function callCli(executable:string|undefined,args:string[]) {
  expect(executable,503,'适配器尚未配置');
  await promisify(execFile)(executable,args,{shell:false,timeout:15000,maxBuffer:65536,windowsHide:true});
}
export async function sendNotificationCli(executable:string,recipient:string,id:string,message:string) {
  try {await callCli(executable,['--recipient',recipient,'--request-id',id,'--message',message]);}
  catch {throw new NotificationError(503,'notify_cli');}
}
export async function notifyReviewer(db:Db,job:Parameters<Handler>[0],tenant:string|undefined,
  link:(reviewId:string,review:{submitter:string;reviewers:string[]})=>URL,deliver:(recipient:string,id:string,message:string,reviewUrl:URL,title:string)=>Promise<unknown>) {
  const {recipient,reviewId,revision,submitter,returned}=job.payload;
  const {rows}=await db.query(`SELECT r.id,r.submitter,r.reviewers,n.title FROM review r JOIN auth_members m
    ON m.tenant_key=$1 AND m.open_id=$2 AND m.active
    ${inheritedTitleJoin('r')}
    WHERE r.id=$3 AND r.revision=$4 AND (
      ($5::boolean AND r.state='returned' AND r.submitter=m.open_id AND m.roles && ARRAY['editor','admin'])
      OR (NOT $5::boolean AND r.state='pending' AND r.reviewers ? m.open_id AND m.roles && ARRAY['reviewer','admin'])
    )`,[tenant,recipient,reviewId,revision,Boolean(returned)]);
  if (!rows.length) return {delivered:false,reason:'review_or_recipient_inactive'};
  const reviewUrl=link(reviewId,rows[0]);
  const title=rows[0].title ?? job.payload.title;
  const lines=[returned?'整份排障流已退回':'排障流待审核',title,'修订 '+revision,'提交人 '+submitter];
  if (reviewUrl.protocol==='http:' && reviewUrl.hostname==='127.0.0.1') lines.push('本机试审，请在运行自助排障平台的电脑上打开审核链接。');
  const message=[...lines,reviewUrl.href].join('\n');
  await deliver(recipient,job.id,message,reviewUrl,title);
  return {delivered:true};
}
export function jobHandler(db:Db):Handler {
  return async job=>{
    switch (job.kind) {
      case 'publish': return publish(db,job.payload.reviewId);
      case 'import':
      case 'model': return runIntakeJob(db,job.kind,job.payload);
      case 'notify': {
        const tenant=job.payload.tenant ?? process.env.FEISHU_TENANT_KEY;
        return notifyReviewer(db,job,tenant,id=>new URL('/api/auth/login?review='+encodeURIComponent(id),process.env.APP_ORIGIN),
          (recipient,id,message)=>{
            expect(process.env.FEISHU_NOTIFY_CLI,503,'适配器尚未配置');
            return sendNotificationCli(process.env.FEISHU_NOTIFY_CLI,recipient,id,message);
          });
      }
      case 'purge': {
        if (process.env.CDN_PURGE_CLI) {
          await callCli(process.env.CDN_PURGE_CLI,['--release-id',job.payload.releaseId,'--slug',job.payload.slug,'--request-id',job.id]);
          return {purged:true};
        }
        expect(process.env.CDN_MODE!=='enabled',503,'已启用 CDN，须配置清理适配器');
        return {sharedCache:false};
      }
      default: throw new Error('Unknown job type');
    }
  };
}
export async function poll(db:Db, signal:AbortSignal, handler:Handler=jobHandler(db), kinds?:string[]) {
  let nextCleanup=0;
  while (!signal.aborted) {
    if (Date.now()>=nextCleanup) {
      nextCleanup=Date.now()+3600000;
      await pruneEvents(db).catch(()=>console.error('event_retention_failed'));
    }
    try { if (await runOne(db,handler,kinds)) continue; }
    catch { console.error('worker_poll_failed'); }
    await pause(500,undefined,{signal}).catch(()=>{});
  }
}
