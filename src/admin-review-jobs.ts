import {setTimeout as pause} from 'node:timers/promises';
import ipaddr from 'ipaddr.js';
import type {Db} from './db.ts';
import {NotificationError,runOne,type Handler} from './jobs.ts';
import {notifyReviewer,sendNotificationCli} from './tasks.ts';
import {publish} from './flows.ts';

export type ReviewNotificationConfig={appId:string;appSecret:string;tenantKey:string;origin:string;verificationToken?:string;encryptKey?:string};
type ConfigSource=()=>ReviewNotificationConfig|undefined;
type Options={transport?:typeof fetch;cli?:string};

export function canShareReviewOrigin(origin:string):boolean {
  try {
    const url=new URL(origin);
    if (url.origin!==origin || url.protocol!=='https:') return false;
    const host=url.hostname.replace(/^\[|\]$/g,'').replace(/\.$/,'');
    if (host==='localhost' || host.endsWith('.localhost')) return false;
    if (!ipaddr.isValid(host)) return true;
    const range=ipaddr.process(host).range();
    return range!=='loopback' && range!=='unspecified';
  } catch {return false;}
}

export function canDeliverReview(origin:string,submitter:string,reviewers:unknown):boolean {
  if (!Array.isArray(reviewers) || !reviewers.length || !reviewers.every(id=>typeof id==='string' && id)) return false;
  if (canShareReviewOrigin(origin)) return true;
  try {
    const url=new URL(origin);
    return url.origin===origin && url.protocol==='http:' && url.hostname==='127.0.0.1' &&
      reviewers.every(id=>id===submitter);
  } catch {return false;}
}

async function feishuPost(transport:typeof fetch,path:string,params:object,token?:string) {
  let res:Response,body:any;
  try {
    res=await transport('https://open.feishu.cn/open-apis/'+path,{
      method:'POST',redirect:'error',signal:AbortSignal.timeout(10000),
      headers:{'Content-Type':'application/json',...(token?{Authorization:'Bearer '+token}:{})},
      body:JSON.stringify(params)
    });
    body=await res.json();
  } catch {throw new NotificationError(503,'feishu_transport');}
  if (res.ok && body?.code===0) return body;
  // Retry an ambiguous delivery or throttle with the same UUID. Preserve only numeric provider codes.
  const code=body?.code;
  const category=Number.isSafeInteger(code) && code!==0 ? `feishu_${code as number}` as const : 'feishu_response';
  const permanent=res.status===401 || res.status===403 || [10014,10015,230006,230013,230025,99991672].includes(code);
  throw new NotificationError(permanent ? 422 : 503,category);
}

const plain=(content:string)=>({tag:'plain_text',content});

export function reviewCard(title:string,revision:number,preview:URL,options:{notificationId?:string;status?:string}) {
  const text=[title,'修订 '+revision];
  if (preview.hostname==='127.0.0.1') text.push('本机试审，请在运行自助排障平台的电脑上打开预览。');
  if (options.status) text.push(options.status);
  const previewButton={tag:'button',text:plain('预览排障流'),url:preview.href};
  const decisions=options.notificationId ? [
    {tag:'button',type:'danger',text:plain('不通过'),value:{notificationId:options.notificationId,decision:'returned'}},
    {tag:'button',type:'primary',text:plain('通过'),value:{notificationId:options.notificationId,decision:'approved'}}
  ] : [];
  return {header:{title:plain('排障流审批'),template:'blue'},
    elements:[{tag:'div',text:plain(text.join('\n'))},{tag:'action',actions:[previewButton,...decisions]}]};
}

async function sendBotMessage(config:ReviewNotificationConfig,transport:typeof fetch,recipient:string,id:string,content:object,msgType:'interactive'|'text') {
  const auth=await feishuPost(transport,'auth/v3/tenant_access_token/internal',{app_id:config.appId,app_secret:config.appSecret});
  if (typeof auth.tenant_access_token!=='string' || !auth.tenant_access_token) throw new NotificationError(503,'feishu_response');
  const result=await feishuPost(transport,'im/v1/messages?receive_id_type=open_id',
    {receive_id:recipient,msg_type:msgType,content:JSON.stringify(content),uuid:id},auth.tenant_access_token);
  if (typeof result.data?.message_id!=='string' || !result.data.message_id) throw new NotificationError(503,'feishu_response');
}

export function adminReviewHandler(db:Db,getConfig:ConfigSource,options:Options={}):Handler {
  return async job=>{
    if (job.kind==='publish') return publish(db,job.payload.reviewId);
    if (job.kind!=='notify') throw new Error('Unsupported admin review job');
    const cfg=getConfig();
    if (!cfg || cfg.tenantKey!==job.payload.tenant) {
      throw new NotificationError(422,'feishu_config');
    }
    const cli=options.cli ?? process.env.FEISHU_NOTIFY_CLI;
    return notifyReviewer(db,job,cfg.tenantKey,(id,review)=>{
      // Recheck the frozen list even for a return to the submitter. The origin may have changed after submission.
      if (!canDeliverReview(cfg.origin,review.submitter,review.reviewers)) throw new NotificationError(422,'feishu_config');
      return new URL('/admin/auth/login?review='+encodeURIComponent(id),cfg.origin);
    },
      (recipient,id,message,url,title)=>{
        if(job.payload.returned) return cli ? sendNotificationCli(cli,recipient,id,message) :
          sendBotMessage(cfg,options.transport ?? fetch,recipient,id,{text:message},'text');
        const enabled=Boolean(cfg.verificationToken || cfg.encryptKey);
        const content=reviewCard(title,job.payload.revision,url,enabled ? {notificationId:id} : {status:'请打开预览页审批。'});
        return sendBotMessage(cfg,options.transport ?? fetch,recipient,id,content,'interactive');
      });
  };
}

export async function pollAdminReviewJobs(db:Db,signal:AbortSignal,getConfig:ConfigSource,options:Options={}) {
  const handler=adminReviewHandler(db,getConfig,options);
  while (!signal.aborted) {
    try { if (getConfig() && await runOne(db,handler,['notify','publish'])) continue; }
    catch { console.error('admin_review_worker_failed'); }
    await pause(500,undefined,{signal}).catch(()=>{});
  }
}
