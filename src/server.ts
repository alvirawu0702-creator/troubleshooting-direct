import { mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { openDb, migrate } from './db.ts';
import { api } from './api.ts';
import { poll } from './tasks.ts';

const local=!process.env.DATABASE_URL;
const dir=resolve(process.env.DATA_DIR||'.data');
if(local) await mkdir(dir,{recursive:true});
const db=await openDb(process.env.DATABASE_URL,local?resolve(dir,'postgres'):undefined);
await migrate(db);
const origin=process.env.APP_ORIGIN??'';
const server=api(db,{appId:process.env.FEISHU_APP_ID??'',appSecret:process.env.FEISHU_APP_SECRET??'',
  tenantKey:process.env.FEISHU_TENANT_KEY??'',origin,redirectUri:origin+'/api/auth/callback'});
const stop=new AbortController();
const worker=local?poll(db,stop.signal):Promise.resolve();
const port=Number(process.env.PORT||3000);
const host=process.env.HOST||'127.0.0.1';
server.listen(port,host,()=>console.log(JSON.stringify({event:'listening',host,port:server.address(),worker:local?'embedded':'separate'})));
function shutdown() {
  stop.abort();
  server.close(()=>{void worker.finally(()=>db.close());});
}
process.once('SIGINT',shutdown);
process.once('SIGTERM',shutdown);
