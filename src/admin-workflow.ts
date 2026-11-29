import type {Db} from './db.ts';
import {visualInstructions,VISUAL_TEMPLATE} from './glm-draft.ts';
import {isDeepStrictEqual} from 'node:util';
import type {Editor} from './admin-library.ts';
import {requireRole} from './auth.ts';
import {expect} from './errors.ts';
import {audit} from './flows.ts';
import {readWorkflowDefinition,validateWorkflowGraph} from './workflow-definition.ts';

const stages=[
  {title:'定位原文和媒体',executor:'程序',description:'保留全文顺序、列表、表格和段落编号，建立图片、视频、风险提示、工具清单及服务章节的来源索引。'},
  {title:'提取步骤和分支',executor:'GLM',description:'通读全文，保留车主和维修人员共用的全部检查及分支。专业与受限操作标记风险，进入这些操作时向车主显示提醒。语义清单 sourcePlan 记录原文提示、适用步骤和故障仍存在时的去向。'},
  {title:'组装判断与去向',executor:'程序',description:'原文明确排障结束时进入「排障完成」，默认没有售后按钮；故障持续、风险或操作前提未满足时，按原文继续检查或转售后。购件说明从检查路径移出。'},
  {title:'排版步骤说明与媒体',executor:'程序',description:'按原文顺序组织段落和清单，将能够定位的图片、视频或视频页面链接放在对应操作旁。归属不明确的素材列入待核对事项。'},
  {title:'核对引用和路径',executor:'程序',description:'检查引用、步骤能否从入口到达、条件是否满足，以及每条分支是否有出口。只有继续检查的按钮会记录观察结果。'},
  {title:'编辑说明与步骤按钮',executor:'程序和编辑者',description:'编辑者可调整步骤风险标记、安全说明、段落和媒体，增删步骤按钮。工单、门店和配件目录可采用默认地址或单独指定 HTTPS 地址，购买具体配件时可填写商品页和 SKU。'}
];

export async function getAdminWorkflow(db:Db,model:string) {
  const definition=await readWorkflowDefinition(db);
  // Report the model's original graph; later human edits are saved on the draft separately.
  const {rows}=await db.query(`SELECT k.model,k.template_version AS "templateVersion",k.created_at AS "createdAt",
    g.draft_id AS "draftId",k.elapsed_ms AS "elapsedMs",k.usage->'documentChecks' AS "documentChecks",
    k.usage->'workflowRevision' AS "workflowRevision",k.usage->'workflowPath' AS "workflowPath",
    CASE WHEN k.usage->>'inputMode'='full-document' THEN 'full-document' ELSE 'legacy-excerpts' END AS "inputMode",
    k.usage->'inputBlocks' AS "inputBlocks",k.usage->'inputCharacters' AS "inputCharacters",
    jsonb_array_length(k.suggestion->'steps') AS "stepCount",
    (SELECT coalesce(sum(jsonb_array_length(s.value->'actions')),0)::integer
      FROM jsonb_array_elements(k.suggestion->'steps') s) AS "buttonCount",
    jsonb_array_length(k.suggestion->'gaps') AS "gapCount"
    FROM local_admin_generations g JOIN knowledge_generations k ON k.id=g.model_generation_id
    WHERE g.draft_id IS NOT NULL AND g.method='ai' AND k.state='ready' AND k.usage->>'provider'='glm'
    ORDER BY k.created_at DESC,k.id DESC LIMIT 1`);
  return {...definition,model,templateVersion:VISUAL_TEMPLATE,prompt:visualInstructions,structuredOutput:'json_object',
    modelCallsPerGeneration:1,stages,lastRun:rows[0] ?? null};
}

export async function saveAdminWorkflow(db:Db,model:string,actor:Editor,body:{revision?:unknown;graph?:unknown}|null){
  return db.tx(async tx=>{
    await requireRole(tx,actor.tenant,actor.id,['admin']);
    expect(body && typeof body.revision==='number' && Number.isSafeInteger(body.revision) && body.revision>0,422,'请提交当前编排版本');
    const graph=validateWorkflowGraph(body.graph);
    await tx.query("SELECT pg_advisory_xact_lock(hashtext('admin-workflow/save'))");
    const current=await readWorkflowDefinition(tx);
    expect(current.revision===body.revision,409,'生成编排已有新版本，请重新读取后再保存');
    if(!isDeepStrictEqual(graph,current.graph)){
      const revision=current.revision+1;
      await tx.query('INSERT INTO admin_workflow_revision(revision,graph,created_by) VALUES($1,$2,$3)',
        [revision,JSON.stringify(graph),actor.id]);
      await audit(tx,actor.id,'save-generation-workflow','workflow',{revision});
    }
    return getAdminWorkflow(tx,model);
  });
}
