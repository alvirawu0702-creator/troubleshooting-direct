import {requireRole} from './auth.ts';
import type {Editor} from './admin-library.ts';
import type {Db} from './db.ts';
import {expect} from './errors.ts';
import {audit,one} from './flows.ts';

const visibility='disabled,visibility_revision AS "visibilityRevision",active_release_id AS "activeReleaseId"';

export function setArticleVisibility(db:Db,flowId:string,editor:Editor,body:any) {
  expect(typeof body.disabled==='boolean' && Number.isSafeInteger(body.expectedRevision) && body.expectedRevision>=0 &&
    (body.expectedActiveId===null || typeof body.expectedActiveId==='string'),422,'请提供禁用状态、读取时的状态修订号和活动版本');
  return db.tx(async tx=>{
    await requireRole(tx,editor.tenant,editor.id,['admin']);
    const current=await one(tx,`SELECT ${visibility} FROM flow f WHERE id=$1 AND EXISTS
      (SELECT 1 FROM draft d JOIN local_admin_library_entries g ON g.draft_id=d.id WHERE d.flow_id=f.id)
      FOR UPDATE OF f`,[flowId]);
    const same=current.disabled===body.disabled;
    const retried=same && current.visibilityRevision===body.expectedRevision+1;
    expect(current.activeReleaseId===body.expectedActiveId && (current.visibilityRevision===body.expectedRevision || retried),
      409,'排障流状态或已审核版本已改变，请刷新列表后核对');
    if(same) return current;
    if(!body.disabled && current.activeReleaseId) {
      const release=await tx.query(`SELECT r.id FROM flow_release r JOIN review v ON v.id=r.review_id
        WHERE r.id=$1 AND r.flow_id=$2 AND r.withdrawn_at IS NULL AND v.state='published'`,[current.activeReleaseId,flowId]);
      expect(release.rows.length,409,'当前发布版本不可用，请重新审核');
    }
    const next=await one(tx,`UPDATE flow SET disabled=$2,visibility_revision=visibility_revision+1
      WHERE id=$1 RETURNING ${visibility}`,[flowId,body.disabled]);
    await audit(tx,editor.id,body.disabled?'disable-flow':'enable-flow',flowId,{...next});
    return next;
  });
}
