import type {IncomingMessage, ServerResponse} from 'node:http';
import type {createAdminIdentity} from './admin-identity.ts';
import {readArticleDraft,workspaceEntryForTenant} from './admin-library.ts';
import {presentDraftInstructions} from './admin-rebuild.ts';
import type {Db} from './db.ts';
import {expect} from './errors.ts';
import {one, requirePlayableGraph, resolveGraph, reviewArticleGraph} from './flows.ts';

type Identity = Pick<Awaited<ReturnType<typeof createAdminIdentity>>, 'authorize'>;
type ReadBody = (req:IncomingMessage, limit:number) => Promise<Record<string,unknown>>;

export async function handleAdminDraftPreview(db:Db, identity:Identity, req:IncomingMessage,
  res:ServerResponse, path:string, readBody:ReadBody):Promise<boolean> {
  const match=/^\/admin\/api\/drafts\/([a-f\d-]{36})\/preview$/.exec(path);
  if (!match) return false;
  expect(req.method==='POST',405,'试读请求须使用 POST');
  const actor=await identity.authorize(req,['admin','editor'],true);
  const {revision,answers}=await readBody(req,65536);
  expect(Number.isSafeInteger(revision),422,'缺少有效的草稿修订号');
  await one(db,`SELECT draft_id FROM local_admin_library_entries g WHERE draft_id=$1 AND ${workspaceEntryForTenant} LIMIT 1`,[match[1],actor.tenant]);
  const saved=await readArticleDraft(db,match[1],actor.tenant);
  expect(saved.revision===revision,409,'草稿修订已变化，请返回编辑器重新打开预览');
  const graph=await presentDraftInstructions(db,saved,actor.tenant);
  requirePlayableGraph(graph);
  const article=await reviewArticleGraph(db,graph,saved.source_id);
  const step=await resolveGraph(db,article,answers);
  res.writeHead(200,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'}).end(JSON.stringify(step));
  return true;
}
