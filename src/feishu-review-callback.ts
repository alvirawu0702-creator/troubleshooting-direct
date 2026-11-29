import {inheritedTitleJoin} from './flow-title.ts';
import {createDecipheriv,createHash,timingSafeEqual} from 'node:crypto';
import type {IncomingHttpHeaders,IncomingMessage,ServerResponse} from 'node:http';
import type {Db} from './db.ts';
import {expect,HttpError} from './errors.ts';
import {decide} from './flows.ts';
import {reviewCard,type ReviewNotificationConfig} from './admin-review-jobs.ts';

function sameSecret(expected:string,actual:unknown):boolean {
  if(typeof actual!=='string') return false;
  const left=Buffer.from(expected),right=Buffer.from(actual);
  return left.length===right.length && timingSafeEqual(left,right);
}

function objectFrom(bytes:Buffer) {
  const body=JSON.parse(bytes.toString('utf8'));
  if (!body || typeof body!=='object' || Array.isArray(body)) throw new Error('object expected');
  return body;
}

function authenticate(raw:Buffer,headers:IncomingHttpHeaders,config:ReviewNotificationConfig) {
  const denied='飞书回调验证失败';
  const {encryptKey,verificationToken}=config;
  expect(encryptKey || verificationToken,503,'请先在飞书连接配置中设置回调凭证');
  let signed=false;
  if(encryptKey && headers['x-lark-signature']!==undefined) {
    const ts=headers['x-lark-request-timestamp'],nonce=headers['x-lark-request-nonce'];
    expect(typeof ts==='string' && /^\d{10}$/.test(ts) && Math.abs(Date.now()/1000-Number(ts))<=300 &&
      typeof nonce==='string' && nonce.length>0 && nonce.length<=256,403,denied);
    const signature=createHash('sha256').update(ts+nonce+encryptKey).update(raw).digest('hex');
    expect(sameSecret(signature,headers['x-lark-signature']),403,denied);
    signed=true;
  }
  let body,encrypted=false;
  try {
    body=objectFrom(raw);
    if(typeof body.encrypt==='string') {
      if(!encryptKey) throw new Error('key required');
      const packet=Buffer.from(body.encrypt,'base64');
      const key=createHash('sha256').update(encryptKey).digest();
      const cipher=createDecipheriv('aes-256-cbc',key,packet.subarray(0,16));
      body=objectFrom(Buffer.concat([cipher.update(packet.subarray(16)),cipher.final()]));
      encrypted=true;
    }
  } catch {throw new HttpError(403,denied);}
  if(body.type==='url_verification') {
    // Feishu can send the initial URL challenge without signature headers.
    expect(verificationToken ? sameSecret(verificationToken,body.token) : signed || encrypted,403,denied);
    expect(typeof body.challenge==='string' && body.challenge.length>0 && body.challenge.length<=512,400,'飞书地址验证参数错误');
  } else {
    expect(encryptKey ? signed : sameSecret(verificationToken!,body.header?.token),403,denied);
    expect(body.schema==='2.0' && body.header?.event_type==='card.action.trigger',400,'回调类型不支持');
    expect(body.header.app_id===config.appId && body.header.tenant_key===config.tenantKey,403,denied);
  }
  return body;
}

export async function handleFeishuReviewCallback(db:Db,config:ReviewNotificationConfig|undefined,req:IncomingMessage,res:ServerResponse) {
  expect(req.method==='POST',405,'卡片回调仅接受 POST 请求');
  expect(config,503,'请先配置飞书连接');
  const chunks:Buffer[]=[];
  let size=0;
  for await (const chunk of req) {
    const bytes=Buffer.from(chunk);
    size+=bytes.length;
    expect(size<=65536,413,'回调内容过大');
    chunks.push(bytes);
  }
  const body=authenticate(Buffer.concat(chunks),req.headers,config);
  const send=(value:object)=>{res.writeHead(200,{'Content-Type':'application/json; charset=utf-8'}).end(JSON.stringify(value));};
  if(body.type==='url_verification') return send({challenge:body.challenge});

  const actor=body.event?.operator,action=body.event?.action;
  expect(typeof actor?.open_id==='string' && actor.open_id && (!actor.tenant_key || actor.tenant_key===config.tenantKey),403,'审批人身份无效');
  const command=action?.value;
  expect(action?.tag==='button' && typeof command?.notificationId==='string' &&
    /^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i.test(command.notificationId) &&
    ['approved','returned'].includes(command.decision),422,'审批按钮无效');
  try {
    // Derive the snapshot, recipient and revision from the notification that produced this card.
    const {rows}=await db.query(`SELECT j.payload,COALESCE(n.title,j.payload->>'title') AS title FROM job j
      JOIN review r ON r.id=j.payload->>'reviewId' ${inheritedTitleJoin('r')}
      WHERE j.id=$1 AND j.kind='notify' AND j.payload->>'tenant'=$2
      AND j.payload->>'recipient'=$3 AND NOT coalesce((j.payload->>'returned')::boolean,false)`,[command.notificationId,config.tenantKey,actor.open_id]);
    expect(rows.length,403,'这张审批卡片未分配给你');
    const {payload:{reviewId,revision},title}=rows[0];
    const result=await decide(db,reviewId,actor.open_id,{revision,decision:command.decision,
      reason:command.decision==='returned'?'审批人在飞书卡片中选择了不通过。':undefined},config.tenantKey);
    const status=result.state==='returned'?'已退回修改。':result.state==='pending'?'已通过，等待其他审批人。':'审批已通过。';
    const preview=new URL('/admin/auth/login?review='+encodeURIComponent(reviewId),config.origin);
    return send({toast:{type:'success',content:status},card:{type:'raw',data:reviewCard(title,revision,preview,{status})}});
  } catch(error) {
    // Business outcomes use Feishu's toast response. Authentication failures never reach this point.
    if(error instanceof HttpError && error.status<500) return send({toast:{type:'error',content:error.message}});
    throw error;
  }
}
