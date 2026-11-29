import { randomUUID } from 'node:crypto';
import type { Db } from './db.ts';
import { expect, HttpError } from './errors.ts';
import { requireRole } from './auth.ts';

export async function enqueue(tx: Db, kind: string, key: string, payload: object) {
  const {rows} = await tx.query('INSERT INTO job(id,kind,dedup,payload) VALUES($1,$2,$3,$4) ON CONFLICT (kind,dedup) DO UPDATE SET dedup=excluded.dedup RETURNING id',
    [randomUUID(),kind,key,JSON.stringify(payload)]);
  return rows[0].id as string;
}
export type Handler = (job: {id:string,kind:string,payload:any}) => Promise<unknown>;
// Provider responses and child process errors may echo credentials or document text.
// Only explicitly classified failures can supply an operator-facing error code.
export class NotificationError extends HttpError {
  readonly category:string;
  constructor(status:number,category:'feishu_transport'|'feishu_config'|'feishu_response'|'notify_cli'|`feishu_${number}`) {
    super(status,category);
    this.category=category;
  }
}
export async function runOne(db:Db, handle:Handler, kinds?:string[]): Promise<boolean> {
  const token = randomUUID();
  const {rows} = await db.query(`UPDATE job SET state='running',token=$1,lease_until=now()+interval '120 seconds',attempts=attempts+1
    WHERE id=(SELECT id FROM job WHERE ($2::text[] IS NULL OR kind=ANY($2::text[]))
    AND payload->>'runner' IS DISTINCT FROM 'workbench'
    AND ((state='queued' AND available_at<=now()) OR (state='running' AND lease_until<=now()))
    ORDER BY available_at,id LIMIT 1 FOR UPDATE SKIP LOCKED) RETURNING *`,[token,kinds ?? null]);
  if (!rows.length) return false;
  const job=rows[0];
  const renew = setInterval(() => { void db.query("UPDATE job SET lease_until=now()+interval '120 seconds' WHERE id=$1 AND token=$2",[job.id,token]).catch(()=>{}); },30000);
  renew.unref();
  async function record(sql:string,params:unknown[],info:object) {
    if (job.kind!=='notify') { await db.query(sql,params); return; }
    await db.tx(async tx=>{
      const {rowCount}=await tx.query(sql,params);
      if (rowCount) await tx.query("INSERT INTO audit(actor,action,resource,info) VALUES('worker','review-notification',$1,$2)",
        [job.payload.reviewId,JSON.stringify({jobId:job.id,recipient:job.payload.recipient,attempt:job.attempts,...info})]);
    });
  }
  try {
    const result = await handle(job);
    await record("UPDATE job SET state='done',result=$3,last_error=NULL,token=NULL,lease_until=NULL WHERE id=$1 AND token=$2",
      [job.id,token,JSON.stringify(result ?? {})],{state:'done',result});
  } catch (error:any) {
    const terminal = job.attempts >= 4 || (error.status >= 400 && error.status < 500);
    // Provider errors can contain URLs, credentials or document text. Persist a category only.
    const label = error instanceof NotificationError ? error.category : String(error.status ?? 'worker_error').slice(0,32);
    const state=terminal?'failed':'queued';
    await record(`UPDATE job SET state=$3,last_error=$4,token=NULL,lease_until=NULL,
      available_at=now()+($5::integer * interval '1 second') WHERE id=$1 AND token=$2`,
      [job.id,token,state,label,Math.min(60,2**job.attempts)],{state,error:label});
  } finally { clearInterval(renew); }
  return true;
}
export async function retryJob(db:Db,id:string,actor:string,tenant:string) {
  return db.tx(async tx=>{
    await requireRole(tx,tenant,actor,['admin']);
    const {rows} = await tx.query("UPDATE job SET state='queued',attempts=0,available_at=now() WHERE id=$1 AND state='failed' RETURNING id,state",[id]);
    expect(rows.length,409,'任务不存在或当前状态不可重试');
    await tx.query("INSERT INTO audit(actor,action,resource,info) VALUES($1,'retry-job',$2,'{}')",[actor,id]);
    return rows[0];
  });
}
