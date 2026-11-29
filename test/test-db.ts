import {randomBytes,scryptSync} from 'node:crypto';
import {join} from 'node:path';
import {openDb, migrate, type Db} from '../src/db.ts';
import {createPasswordAccounts} from '../src/admin-passwords.ts';

// URL-shaped fixture destinations. The test suites never send traffic to these hosts.
export const testService={ticket:'https://support.fleet.internal/ticket',store:'https://support.fleet.internal/stores'};
export const bootstrapLogin={username:'admin',password:randomBytes(24).toString('base64url')};
export async function seedPasswordFixture(db:Db) {
  await createPasswordAccounts(db);
  const salt=randomBytes(16);
  const key=scryptSync(bootstrapLogin.password,salt,64,{N:32768,maxmem:64*1024*1024});
  await db.query("UPDATE admin_password_accounts SET verifier=$1 WHERE username='admin' AND bootstrap",
    [salt.toString('hex')+':'+key.toString('hex')]);
}
export async function preparePasswordWorkspace(directory:string) {
  const db=await openDb('',join(directory,'database'));
  try {await migrate(db);await seedPasswordFixture(db);} finally {await db.close();}
}

// The optional real-PostgreSQL run only creates objects inside a unique test schema.
export async function testDb():Promise<Db> {
  if (!process.env.TEST_DATABASE_URL) return openDb('');
  const url=new URL(process.env.TEST_DATABASE_URL);
  const schema='flow_test_'+randomBytes(12).toString('hex');
  const control=await openDb(url.href);
  await control.query('CREATE SCHEMA '+schema);
  url.searchParams.set('options','-c search_path='+schema);
  const db=await openDb(url.href);
  return {...db,close:async ()=>{
    try { await db.close(); await control.query('DROP SCHEMA '+schema+' CASCADE'); }
    finally { await control.close(); }
  }};
}
