import {requireRole} from './auth.ts';
import type {Db} from './db.ts';
import {expect} from './errors.ts';
import {audit,one,serviceLinks} from './flows.ts';
import {defaultServiceLinks} from './service-defaults.ts';
import type {Editor} from './admin-library.ts';

const fields=Object.keys(defaultServiceLinks);

// The core flow API reads flow.service_links when saving and freezing a review.
// Only mirror the local library's flows. Review and release snapshots keep their URLs.
async function applyToLibrary(tx:Db,service:Record<string,string>) {
  await tx.query(`UPDATE flow f SET service_links=$1::jsonb
    WHERE f.service_links IS DISTINCT FROM $1::jsonb AND EXISTS (
      SELECT 1 FROM draft d JOIN local_admin_library_entries g ON g.draft_id=d.id WHERE d.flow_id=f.id)`,[JSON.stringify(service)]);
}

export async function initializeServiceSettings(tx:Db) {
  await tx.query(`CREATE TABLE IF NOT EXISTS local_admin_service_settings (
    singleton boolean PRIMARY KEY CHECK(singleton), service jsonb NOT NULL)`);
  const inserted=await tx.query(`INSERT INTO local_admin_service_settings VALUES (true,$1)
    ON CONFLICT(singleton) DO NOTHING RETURNING singleton`,[JSON.stringify(defaultServiceLinks)]);
  if(inserted.rows.length) await applyToLibrary(tx,defaultServiceLinks);
}

export async function readSystemServiceLinks(db:Db) {
  return (await one(db,'SELECT service FROM local_admin_service_settings WHERE singleton FOR SHARE',[])).service;
}

export async function saveSystemServiceLinks(db:Db,editor:Editor,body:any) {
  expect(fields.every(key=>typeof body[key]==='string' && typeof body.expectedService?.[key]==='string'),
    422,'请提供完整的系统跳转地址和读取时的配置');
  const service=serviceLinks(body);
  return db.tx(async tx=>{
    await requireRole(tx,editor.tenant,editor.id,['admin']);
    const current=(await one(tx,'SELECT service FROM local_admin_service_settings WHERE singleton FOR UPDATE',[])).service;
    expect(fields.every(key=>current[key]===body.expectedService[key]),409,'系统跳转地址已被其他管理员修改，请重新载入后核对');
    await tx.query('UPDATE local_admin_service_settings SET service=$1 WHERE singleton',[JSON.stringify(service)]);
    await applyToLibrary(tx,service);
    await audit(tx,editor.id,'configure-service-links','local-admin',{service});
    return service;
  });
}
