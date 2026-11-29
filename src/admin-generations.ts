import {createHash} from 'node:crypto';
import type {Db} from './db.ts';
import type {AdminSettings} from './admin-settings.ts';
import {articleForGeneration,readArticleDraft,type Editor} from './admin-library.ts';
import {requireRole} from './auth.ts';
import {audit,createDraft,one} from './flows.ts';
import {expect,HttpError,nonempty} from './errors.ts';
import {GlmTransportError} from './glm.ts';
import {queueFullDocumentModel,readLocalFullModelInput,runIntakeJob,saveModelResult} from './intake.ts';
import {generateLocalDraft} from './local-generator.ts';
import {lockKnowledgeSource} from './knowledge-generation-source.ts';
import {readWorkflowDefinition} from './workflow-definition.ts';
import {evaluateWorkflow} from './workflow-evaluation.ts';

const interrupted='后台服务已重启，这次生成未完成。可以用已导入的原文重新生成。';

export async function initializeAdminGenerations(db:Db,settings:AdminSettings) {
  // The local console holds the exclusive workspace lock. A running row at startup lost its worker.
  await db.tx(async tx=>{
    await tx.query(`ALTER TABLE local_admin_generations
      ADD COLUMN IF NOT EXISTS run_state text, ADD COLUMN IF NOT EXISTS started_at timestamptz,
      ADD COLUMN IF NOT EXISTS run_error text, ADD COLUMN IF NOT EXISTS target_flow text,
      ADD COLUMN IF NOT EXISTS workflow_snapshot jsonb`);
    await tx.query(`CREATE TABLE IF NOT EXISTS local_admin_generation_aliases(
      request_key text PRIMARY KEY, canonical_key text NOT NULL REFERENCES local_admin_generations(request_key))`);
    await tx.query(`ALTER TABLE local_admin_generation_aliases ADD COLUMN IF NOT EXISTS actor_id text,
      ADD COLUMN IF NOT EXISTS tenant_key text, ADD COLUMN IF NOT EXISTS request_hash text`);
    await tx.query(`CREATE INDEX IF NOT EXISTS admin_knowledge_generating ON local_admin_generations(source_id)
      WHERE run_state='running' AND draft_id IS NULL`);
    await tx.query(`UPDATE job SET state='failed',last_error='interrupted' WHERE state<>'done' AND id IN
      (SELECT job_id FROM local_admin_generations WHERE run_state='running' AND draft_id IS NULL)`);
    await tx.query(`UPDATE local_admin_generations SET run_state='failed',run_error=$1
      WHERE run_state='running' AND draft_id IS NULL`,[interrupted]);
  });
  const active=new Map<string,{ai:boolean,promise:Promise<any>}>();
  const rowForKey=`SELECT g.*,a.request_hash AS alias_hash,a.actor_id AS alias_actor,a.tenant_key AS alias_tenant,
    d.flow_id AS saved_flow,r.knowledge_id,r.revision AS knowledge_revision FROM local_admin_generations g LEFT JOIN local_admin_generation_aliases a
    ON a.request_key=$1 AND a.canonical_key=g.request_key LEFT JOIN draft d ON d.id=g.draft_id
    LEFT JOIN kb_revision r ON r.source_id=g.source_id
    WHERE g.request_key=COALESCE((SELECT canonical_key FROM local_admin_generation_aliases WHERE request_key=$1),$1)`;
  async function summary(row:any) {
    const state=row.draft_id?'succeeded':row.run_state || 'failed';
    const provenance='knowledge_id' in row?row:(await db.query(
      'SELECT knowledge_id,revision AS knowledge_revision FROM kb_revision WHERE source_id=$1',[row.source_id])).rows[0];
    return {requestKey:row.public_key ?? row.request_key,state,method:row.method,sourceId:row.source_id,flowId:row.saved_flow ?? row.target_flow,
      ...(row.workflow_snapshot && {workflowRevision:row.workflow_snapshot.revision}),
      ...(provenance?.knowledge_id && {knowledgeId:provenance.knowledge_id,knowledgeRevision:provenance.knowledge_revision}),
      startedAt:row.started_at ?? row.created_at,...(row.draft_id && {draftId:row.draft_id}),
      ...(state==='failed' && {error:row.run_error || '此前生成未完成，可以用已导入的原文重新生成。'})};
  }
  async function status(key:string,editor:Editor) {
    const {rows}=await db.query(rowForKey+' AND COALESCE(a.actor_id,g.actor_id)=$2 AND COALESCE(a.tenant_key,g.tenant_key)=$3',[key,editor.id,editor.tenant]);
    expect(rows[0],404,'未找到这次生成任务');
    return summary({...rows[0],public_key:key});
  }
  async function register(body:any,editor:Editor,asynchronous:boolean) {
    const key=nonempty(body.requestKey,'requestKey',128);
    const knowledgeId=body.knowledgeId===undefined?null:nonempty(body.knowledgeId,'knowledgeId',128);
    const revision=body.knowledgeRevision;
    expect(knowledgeId ? body.sourceId===undefined && Number.isSafeInteger(revision) && revision>0 : revision===undefined,
      422,'请选择明确的知识版本');
    const legacySourceId=knowledgeId ? null : nonempty(body.sourceId,'sourceId');
    const method=body.method;
    expect(method==='ai' || method==='local',422,'请选择生成方式');
    const args=[knowledgeId ? [knowledgeId,revision] : legacySourceId,method,body.blocks,body.accountReview,body.configId];
    if (body.flowId!==undefined) args.push(nonempty(body.flowId,'flowId',128));
    const hash=createHash('sha256').update(JSON.stringify(args)).digest('hex');
    return db.tx(async tx=>{
      await requireRole(tx,editor.tenant,editor.id,method==='ai'?['admin']:['editor','admin']);
      await tx.query('SELECT pg_advisory_xact_lock(hashtext($1))',['admin-generation-request/'+key]);
      const {rows:[existing]}=await tx.query(rowForKey,[key]);
      if(existing) {
        expect((existing.alias_actor ?? existing.actor_id)===editor.id && (existing.alias_tenant ?? existing.tenant_key)===editor.tenant &&
          (existing.alias_hash ?? existing.request_hash)===hash,
          409,'同一请求标识已用于其他生成参数或编辑会话');
        if(existing.draft_id || existing.run_state==='running' || asynchronous || knowledgeId || existing.alias_actor)
          return {row:{...existing,public_key:key},launch:false};
      }
      const source=await lockKnowledgeSource(tx,knowledgeId ? {knowledgeId,revision} : {sourceId:legacySourceId!});
      const sourceId=source?.source_id ?? legacySourceId;
      await one(tx,"SELECT id FROM knowledge_imports WHERE id=$1 AND state='ready'",[sourceId]);
      if (body.flowId) await articleForGeneration(tx,editor,body.flowId);
      async function share(row:any,publicKey:string) {
        await tx.query(`INSERT INTO local_admin_generation_aliases(request_key,canonical_key,request_hash,actor_id,tenant_key)
          VALUES($1,$2,$3,$4,$5)`,[key,row.request_key,hash,editor.id,editor.tenant]);
        return {row:{...row,public_key:publicKey},launch:false};
      }
      const workflow=method==='ai' && !existing ? await readWorkflowDefinition(tx) : null;
      if(source && !existing){
        const owner=source.id;
        if(body.flowId){
          const linked=await tx.query('SELECT 1 FROM kb_flow_link WHERE knowledge_id=$1 AND flow_id=$2',[owner,body.flowId]);
          expect(linked.rows.length,409,'该排障流未关联所选知识');
        }else{
          const links=await tx.query('SELECT flow_id FROM kb_flow_link WHERE knowledge_id=$1 ORDER BY flow_id LIMIT 2',[owner]);
          expect(links.rows.length<2,409,'此知识关联了多条历史排障流，请选择要查看的流程');
          if(links.rows[0]){
            await articleForGeneration(tx,editor,links.rows[0].flow_id);
            const {rows:[last]}=await tx.query(`SELECT g.*,d.flow_id AS saved_flow FROM local_admin_generations g
              JOIN draft d ON g.draft_id=d.id WHERE d.flow_id=$1 ORDER BY g.created_at DESC,d.id DESC LIMIT 1`,[links.rows[0].flow_id]);
            expect(last,409,'此知识已有关联的历史排障流，请打开「查看排障流」');
            return share(last,key);
          }
        }
        const {rows:[pending]}=await tx.query(`SELECT g.* FROM local_admin_generations g JOIN kb_revision r ON r.source_id=g.source_id
          WHERE r.knowledge_id=$1 AND g.target_flow IS NOT DISTINCT FROM $2 AND g.run_state='running' AND g.draft_id IS NULL
          ORDER BY g.started_at LIMIT 1`,[owner,body.flowId ?? null]);
        if(pending){
          expect(pending.source_id===sourceId,409,'该知识的其他版本正在生成，请待其完成后再试');
          if(workflow && pending.method==='ai')expect(pending.workflow_snapshot?.revision===workflow.revision,409,
            '此知识正在使用较早的编排生成，请等待完成后生成新版本');
          return share(pending,key);
        }
      }
      const config=settings.glmStatus();
      if(method==='ai'){
        expect(config.available,409,'请在系统设置中配置 GLM API Key');
        expect(body.configId===config.settingsVersion,409,'模型配置已变化，请刷新页面后重新生成');
      }
      if(existing) {
        const row=await one(tx,`UPDATE local_admin_generations SET run_state='running',started_at=now(),run_error=NULL,target_flow=$2
          WHERE request_key=$1 RETURNING *`,[existing.request_key,body.flowId ?? null]);
        return {row,launch:true};
      }
      if(method==='ai'){
        expect(!Object.hasOwn(body,'blocks') && !Object.hasOwn(body,'accountReview'),409,'生成方式已更新，请刷新页面后使用全文生成');
        // Different tabs may each create a key for the same in-flight generation.
        const {rows:[inFlight]}=await tx.query(`SELECT * FROM local_admin_generations
          WHERE request_hash=$1 AND actor_id=$2 AND tenant_key=$3 AND run_state='running'
            AND workflow_snapshot->>'revision'=$4 LIMIT 1`,[hash,editor.id,editor.tenant,String(workflow!.revision)]);
        if(inFlight) {
          return share(inFlight,inFlight.request_key);
        }
      }
      const job=method==='ai' ? await queueFullDocumentModel(tx,sourceId,editor.id,key,config.settingsVersion) : null;
      const row=await one(tx,`INSERT INTO local_admin_generations
        (request_key,request_hash,source_id,method,job_id,model_generation_id,actor_id,tenant_key,run_state,started_at,target_flow,workflow_snapshot)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,'running',now(),$9,$10) RETURNING *`,
        [key,hash,sourceId,method,job?.jobId ?? null,job?.id ?? null,editor.id,editor.tenant,body.flowId ?? null,workflow&&JSON.stringify(workflow)]);
      return {row,launch:true};
    });
  }

  async function execute(row:any,editor:Editor) {
    const start=Date.now(),model=row.method==='ai'?settings.glmExecution():null;
    const checkRole=(tx:Db)=>requireRole(tx,editor.tenant,editor.id,model?['admin']:['editor','admin']);
    const input=model ? await db.tx(async tx=>{
      await checkRole(tx);
      await lockKnowledgeSource(tx,{sourceId:row.source_id});
      return readLocalFullModelInput(tx,row.model_generation_id,model,model.callModel);
    }) : null;
    // No database transaction is open while GLM generates the document.
    const workflow=row.workflow_snapshot && input && !('state' in input)
      ? evaluateWorkflow(row.workflow_snapshot.graph,input.src.blocks) : null;
    const generated=model && input && !('state' in input)
      ? await model.callModel(input.endpoint,input.blocks,input.template,workflow?.instructions) : null;
    return db.tx(async tx=>{
      await checkRole(tx);
      const source=await lockKnowledgeSource(tx,{sourceId:row.source_id});
      const target=row.target_flow ? await articleForGeneration(tx,editor,row.target_flow) : null;
      const current=await one(tx,`SELECT * FROM local_admin_generations
        WHERE request_key=$1 AND source_id=$2 AND request_hash=$3 FOR UPDATE`,[row.request_key,row.source_id,row.request_hash]);
      if(current.draft_id) return readArticleDraft(tx,current.draft_id);
      let graph;
      if(model){
        let result;
        if(input && !('state' in input) && generated) {
          if(source && generated.suggestion && typeof generated.suggestion==='object' && !Array.isArray(generated.suggestion))
            generated.suggestion.title=source.title;
          result=await saveModelResult(tx,input,generated,start,model,
            workflow ? {workflowRevision:row.workflow_snapshot.revision,workflowPath:workflow.path} : undefined);
        }
        else if(input && 'state' in input) result=input;
        else result=await runIntakeJob(tx,'model',{id:row.model_generation_id},model.callModel,false,model);
        expect(result.state==='ready',409,'模型任务已失效，请刷新页面后重新生成');
        graph=(await one(tx,'SELECT suggestion FROM knowledge_generations WHERE id=$1',[row.model_generation_id])).suggestion;
        await tx.query("UPDATE job SET state='done',attempts=attempts+1,last_error=NULL,result=$2 WHERE id=$1 AND state<>'done'",[row.job_id,JSON.stringify(result)]);
      }else{
        const src=await one(tx,'SELECT title,blocks FROM knowledge_imports WHERE id=$1',[row.source_id]);
        graph=generateLocalDraft(src.title,src.blocks);
      }
      const flowId=target ?? await articleForGeneration(tx,editor);
      const draft=await createDraft(tx,editor.id,flowId,{sourceId:row.source_id,graph},editor.tenant);
      if(source) {
        await audit(tx,editor.id,'generate-knowledge-flow',source.id,
          {revision:source.revision,sourceId:row.source_id,flowId,draftId:draft.id,method:row.method,requestKey:row.request_key});
      }
      await tx.query("UPDATE local_admin_generations SET draft_id=$2,updated_at=now(),run_state='succeeded',run_error=NULL WHERE request_key=$1",[row.request_key,draft.id]);
      return draft;
    });
  }

  let dispatching=0;
  async function submit(body:any,editor:Editor,asynchronous:boolean) {
    // Include registration so changing the provider configuration cannot race with dispatch.
    const ai=body.method==='ai';
    if(ai)dispatching++;
    try{
      const {row,launch}=await register(body,editor,asynchronous);
      if(row.draft_id) return asynchronous?summary(row):readArticleDraft(db,row.draft_id);
      if(row.run_state!=='running') return summary(row);
      let promise=active.get(row.request_key)?.promise;
      if(launch){
        const start=Date.now();
        promise=execute(row,editor).catch(async(error:unknown)=>{
          const message=error instanceof HttpError && error.status!==500 ? error.message : '后台处理生成任务失败，请稍后重试。';
          const category=error instanceof GlmTransportError ? error.category : error instanceof HttpError ? String(error.status) : 'worker_error';
          await db.tx(async tx=>{
            await tx.query(`UPDATE local_admin_generations SET run_state='failed',run_error=$2,updated_at=now()
              WHERE request_key=$1 AND source_id=$3 AND request_hash=$4 AND draft_id IS NULL`,[row.request_key,message,row.source_id,row.request_hash]);
            if(row.job_id) await tx.query("UPDATE job SET state='failed',attempts=attempts+1,last_error=$2 WHERE id=$1 AND state<>'done'",[row.job_id,category]);
          });
          if(error instanceof GlmTransportError) console.warn(JSON.stringify({jobId:row.job_id,failure:category,elapsedMs:Date.now()-start}));
          throw error;
        }).finally(()=>{
          if(active.get(row.request_key)?.promise===promise) active.delete(row.request_key);
        });
        active.set(row.request_key,{promise,ai});
        // Asynchronous callers observe the durable failure through GET.
        void promise.catch(()=>{});
      }
      if(asynchronous) return summary(row);
      if(promise) return await promise;
      // A concurrent synchronous replay may arrive as the first call is completing.
      const current=await status(row.public_key ?? row.request_key,editor);
      if(current.draftId) return readArticleDraft(db,current.draftId);
      throw new HttpError(409,current.error || '此任务正在生成，请稍后查看。');
    }finally{if(ai)dispatching--;}
  }
  return {submit,status,busy:()=>dispatching>0||[...active.values()].some(run=>run.ai),
    drain:()=>Promise.allSettled([...active.values()].map(run=>run.promise))};
}
