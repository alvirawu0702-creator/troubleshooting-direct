import { readFile, mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import {randomUUID} from 'node:crypto';
import { api } from '../src/api.ts';
import { openDb, migrate } from '../src/db.ts';
import { createImport, runIntakeJob } from '../src/intake.ts';
import { configureFlow, createDraft,snapshotDigest } from '../src/flows.ts';
import {engineerView,preflight,publicSummary} from '../src/graph.ts';

if (process.env.NODE_ENV==='production') throw new Error('示例仅供本机开发');
const dir=await mkdtemp(join(tmpdir(),'flow-demo-'));
process.env.OBJECT_DIR=dir;
delete process.env.S3_BUCKET;
const db=await openDb('');
const tenant='demo-tenant',editor='ou_demo_editor',reviewer='ou_demo_reviewer';
await migrate(db);
const graph=JSON.parse(await readFile(new URL('alarm-14.json',import.meta.url),'utf8'));
await db.query("INSERT INTO auth_members(tenant_key,open_id,roles) VALUES ($1,$2,ARRAY['admin','editor']),($1,$3,ARRAY['reviewer'])",[tenant,editor,reviewer]);
const source=await createImport(db,editor,{kind:'text',title:'14 号报警验收样本',content:'仅使用模拟观察结果验证排障路径。'});
await runIntakeJob(db,'import',{id:source.id});
const flow=await configureFlow(db,editor,{slug:'alarm-14',service:graph.service},tenant);
const draft=await createDraft(db,editor,flow.id,{sourceId:source.id,graph},tenant);
// This disposable database contains a sample snapshot for the read APIs. A sample has
// no real service destinations and cannot pass the production submission workflow.
const defects=preflight(graph);
if(defects.length)throw Error('本地测试样本无法试走：'+defects.map(i=>i.message).join('，'));
const release={id:randomUUID()};
await db.tx(async tx=>{
  const review=randomUUID(),snapshot=engineerView(graph),summary=publicSummary(graph);
  await tx.query(`INSERT INTO review(id,draft_id,flow_id,revision,source_id,graph,reviewers,submitter,state,expected_epoch,decided_by,decided_at)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,'published',0,$9,now())`,
    [review,draft.id,flow.id,draft.revision,source.id,JSON.stringify(graph),JSON.stringify([reviewer]),editor,reviewer]);
  await tx.query(`INSERT INTO flow_release(id,flow_id,review_id,summary,graph,summary_hash,graph_hash)
    VALUES($1,$2,$3,$4,$5,$6,$7)`,[release.id,flow.id,review,JSON.stringify(summary),JSON.stringify(snapshot),snapshotDigest(summary),snapshotDigest(snapshot)]);
  await tx.query('UPDATE flow SET active_release_id=$1,epoch=1 WHERE id=$2',[release.id,flow.id]);
  await tx.query("UPDATE draft SET state='published' WHERE id=$1",[draft.id]);
});
const server=api(db,{origin:'',redirectUri:'',appId:'',appSecret:'',tenantKey:tenant});
server.listen(Number(process.env.PORT||3000),'127.0.0.1',()=>{
  const a=server.address();
  if (!a || typeof a==='string') return;
  const origin='http://127.0.0.1:'+a.port;
  console.log('模拟数据，仅供本地接口验证。按 Ctrl+C 退出。');
  console.log('GET '+origin+'/api/public/flows/alarm-14');
  console.log('GET '+origin+'/api/public/releases/'+release.id);
  console.log('POST '+origin+'/api/public/releases/'+release.id+'/steps/resolve   {"answers":[]}');
});
function shutdown() { server.close(async ()=>{await db.close();await rm(dir,{recursive:true,force:true});}); }
process.once('SIGINT',shutdown);process.once('SIGTERM',shutdown);
