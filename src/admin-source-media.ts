import type {Db} from './db.ts'
import {one} from './flows.ts'
import {expect,nonempty} from './errors.ts'
import {createMedia,readMedia} from './media.ts'
import {sourceMediaCatalog} from './source-media.ts'
import {requireRole} from './auth.ts'
import {workspaceEntryForTenant,type Editor} from './admin-library.ts'

async function context(db:Db,draftId:string,editor:Editor) {
  const row=await one(db,`SELECT d.state,k.blocks FROM draft d JOIN knowledge_imports k ON k.id=d.source_id
    JOIN local_admin_library_entries g ON g.draft_id=d.id WHERE d.id=$1 AND ${workspaceEntryForTenant}`,[draftId,editor.tenant])
  const items=sourceMediaCatalog(row.blocks)
  return {row,items}
}
async function ownerCopy(db:Db,assetId:string) {
  // Owner images carry the original hash after the identifier, videos preserve the identifier.
  return (await db.query("SELECT id FROM media_versions WHERE audience='owner' AND rights<>'' AND split_part(source,'#',1)=$1 ORDER BY id LIMIT 1",[assetId])).rows[0]?.id as string|undefined
}
export async function listSourceMedia(db:Db,draftId:string,editor:Editor) {
  const {items}=await context(db,draftId,editor)
  const ids=items.flatMap(item=>item.assetId?[item.assetId]:[])
  const {rows}=await db.query("SELECT id,split_part(source,'#',1) AS original FROM media_versions WHERE audience='owner' AND rights<>'' AND split_part(source,'#',1)=ANY($1::text[]) ORDER BY id",[ids])
  const copies=new Map(rows.map(row=>[row.original,row.id]))
  return items.map(item=>({...item,ownerAssetId:copies.get(item.assetId)}))
}
export async function draftMedia(db:Db,draftId:string,id:string,editor:Editor) {
  const {items}=await context(db,draftId,editor)
  if (!items.some(item=>item.assetId===id)) {
    const original=(await db.query("SELECT split_part(source,'#',1) AS original FROM media_versions WHERE id=$1 AND audience='owner'",[id])).rows[0]?.original
    expect(original && items.some(item=>item.assetId===original),404,'此草稿没有引用该素材')
  }
  return readMedia(db,id,false)
}
export async function approveSourceMedia(db:Db,draftId:string,body:any,editor:Editor) {
  return db.tx(async tx=>{
    await requireRole(tx,editor.tenant,editor.id,['editor','admin'])
    const {row,items}=await context(tx,draftId,editor)
    expect(row.state==='editing',409,'请选择可编辑的草稿')
    const rights=nonempty(body.rights,'rights',2000)
    const item=items.find(item=>item.blockId===body.blockId)
    expect(item?.assetId,422,'未找到该原文素材')
    const original=await one(tx,'SELECT id,filename FROM media_versions WHERE id=$1 FOR UPDATE',[item.assetId])
    const saved=await ownerCopy(tx,original.id)
    if (saved) return {assetId:saved}
    const result=await createMedia(tx,editor.id,{sourceAssetId:original.id,filename:original.filename,alt:item.title,rights,audience:'owner'})
    return {assetId:result.id}
  })
}
