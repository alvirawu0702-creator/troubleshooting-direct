import { openDb } from './db.ts';
import { poll } from './tasks.ts';
if (!process.env.DATABASE_URL) throw new Error('Dedicated worker requires DATABASE_URL; local mode runs worker inside the API process.');
const db=await openDb();
const stop=new AbortController();
process.on('SIGINT',()=>stop.abort());
process.on('SIGTERM',()=>stop.abort());
try { await poll(db,stop.signal); } finally { await db.close(); }
