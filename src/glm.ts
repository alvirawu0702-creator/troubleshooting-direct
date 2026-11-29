import {expect, HttpError} from './errors.ts';
import {parseModelResponse, type CallModel} from './intake.ts';
import {documentIndex} from './document-rules.ts';
import {EXCERPT_VISUAL_TEMPLATE,PATH_TEMPLATE,PREVIOUS_FULL_TEMPLATE,RULES_TEMPLATE,BODY_TEMPLATE,COMPLETION_TEMPLATE,LANGUAGE_TEMPLATE,usesDocumentRules,excerptVisualInstructions,pathInstructions,previousFullInstructions,rulesInstructions,bodyInstructions,completionInstructions,languageInstructions,visualInstructions} from './glm-draft.ts';

export const GLM_ENDPOINT='https://open.bigmodel.cn/api/paas/v4/chat/completions';
export const DEFAULT_GLM_MODEL='glm-4.7-flash';
const generationTimeoutMs=4*60*1000;

const transportMessages={
  glm_dns:'本机无法解析智谱服务域名 open.bigmodel.cn，请检查 DNS 和网络连接后重试',
  glm_tls:'本机与智谱建立安全连接时 TLS 校验或握手失败，请检查系统时间、证书和网络代理后重试',
  glm_connect_timeout:'本机连接智谱服务超时，请检查网络和代理后重试',
  glm_connect:'本机无法连接智谱服务，请检查网络和代理后重试',
  glm_interrupted:'与智谱的连接中断，未收到完整生成结果。请检查网络后重试',
  glm_response_timeout:'等待智谱返回生成结果超时，本次未保存草稿。可以稍后重试',
  glm_body_timeout:'智谱已开始响应，但读取完整结果超时，本次未保存草稿。可以稍后重试',
  glm_network:'请求智谱时发生网络错误，本次未收到生成结果。请检查网络后重试'
};
type TransportCategory=keyof typeof transportMessages;

export class GlmTransportError extends HttpError {
  readonly category:TransportCategory;
  constructor(category:TransportCategory) {
    super(category.endsWith('_timeout')?504:503,transportMessages[category]);
    this.category=category;
  }
}

// fetch wraps socket and TLS errors in TypeError.cause; multi-address connects may give an AggregateError.
function transportCodes(error:unknown):Set<string> {
  const pending=[error], seen=new Set<object>(), codes=new Set<string>();
  while (pending.length) {
    const current=pending.pop();
    if (!current || typeof current!=='object' || seen.has(current)) continue;
    seen.add(current);
    if ('code' in current && typeof current.code==='string') codes.add(current.code);
    if ('name' in current && current.name==='TimeoutError') codes.add('TimeoutError');
    if ('cause' in current) pending.push(current.cause);
    if (current instanceof AggregateError) pending.push(...current.errors);
  }
  return codes;
}

function transportFailure(error:unknown,deadline:AbortSignal,receivedHeaders:boolean) {
  const codes=transportCodes(error);
  const has=(...values:string[])=>values.some(value=>codes.has(value));
  let category:TransportCategory;
  if (deadline.aborted || has('TimeoutError'))
    category=receivedHeaders?'glm_body_timeout':'glm_response_timeout';
  else if (has('UND_ERR_HEADERS_TIMEOUT')) category='glm_response_timeout';
  else if (has('UND_ERR_BODY_TIMEOUT')) category='glm_body_timeout';
  else if (has('UND_ERR_CONNECT_TIMEOUT')) category='glm_connect_timeout';
  else if (has('ENOTFOUND','EAI_AGAIN','EAI_FAIL')) category='glm_dns';
  else if ([...codes].some(code=>/^(?:CERT_|ERR_TLS_|ERR_SSL_|UNABLE_TO_(?:VERIFY|GET)|DEPTH_ZERO_SELF_SIGNED_CERT|SELF_SIGNED_CERT_IN_CHAIN)/.test(code))) category='glm_tls';
  else if (has('ECONNREFUSED','EHOSTUNREACH','ENETUNREACH','EADDRNOTAVAIL','EACCES','EPERM')) category='glm_connect';
  else if (has('ETIMEDOUT')) category=receivedHeaders?'glm_body_timeout':'glm_connect_timeout';
  else if (receivedHeaders || has('ECONNRESET','EPIPE','UND_ERR_SOCKET')) category='glm_interrupted';
  else category='glm_network';
  return new GlmTransportError(category);
}

export function glmClient(model:string,getKey:()=>string,request:typeof fetch=fetch):CallModel {
  return async (endpoint,blocks,templateVersion,workflowInstructions)=>{
    expect(endpoint===GLM_ENDPOINT,422,'GLM 服务地址无效');
    const apiKey=getKey();
    const deadline=AbortSignal.timeout(generationTimeoutMs);
    let receivedHeaders=false;
    // Keep reasoning available for conditional branches while reserving more output for the graph.
    const full=usesDocumentRules(templateVersion) || templateVersion===PATH_TEMPLATE || templateVersion===PREVIOUS_FULL_TEMPLATE;
    const prompt=templateVersion===EXCERPT_VISUAL_TEMPLATE?excerptVisualInstructions:
      templateVersion===PREVIOUS_FULL_TEMPLATE?previousFullInstructions:templateVersion===PATH_TEMPLATE?pathInstructions:templateVersion===RULES_TEMPLATE?rulesInstructions:templateVersion===BODY_TEMPLATE?bodyInstructions:templateVersion===COMPLETION_TEMPLATE?completionInstructions:templateVersion===LANGUAGE_TEMPLATE?languageInstructions:visualInstructions;
    const inventory=usesDocumentRules(templateVersion)?documentIndex(blocks):undefined;
    const guidance=inventory?'\n以下为程序初步识别的原文章节索引，请在 sourcePlan 补充未识别的提示和工具并确定适用范围。通过程序组装独立判断，避免在图中重复画。索引 '+JSON.stringify(inventory):'';
    const additional=full && workflowInstructions?.length
      ? '\n在满足上述原文依据、风险确认和 JSON 结构要求的前提下，依次应用以下工作台生成指令：\n'+
        workflowInstructions.map((text,index)=>(index+1)+'. '+text).join('\n') : '';
    const generationOptions=model==='glm-5.2' && full
      ? {max_tokens:32768,thinking:{type:'enabled'},reasoning_effort:'high'}
      : {max_tokens:/^glm-4\.7(?:-|$)/.test(model)?16384:8192};
    try {
      const response=await request(GLM_ENDPOINT,{
        method:'POST',redirect:'error',signal:deadline,
        headers:{authorization:'Bearer '+apiKey,'content-type':'application/json'},
        body:JSON.stringify({model,messages:[{role:'system',content:prompt+guidance+additional},{role:'user',content:JSON.stringify(blocks)}],
          response_format:{type:'json_object'},...generationOptions,stream:false})
      });
      receivedHeaders=true;
      if (!response.ok) {
        if (response.status===413) {await response.body?.cancel();throw new HttpError(422,'文档超出模型服务的请求长度上限，请按业务主题拆分后重试');}
        if (response.status===400) {
          const detail=await response.json().catch(()=>null);
          if (/context.{0,32}(length|window|limit)|(?:tokens?|length).{0,28}(exceed|limit|too long)|上下文.{0,16}(长|限)|文本.{0,8}过长|内容.{0,8}过长/iu.test(String(detail?.error?.message ?? '')))
            throw new HttpError(422,'完整文档超出当前模型的上下文，请按业务主题拆分后重试');
        } else await response.body?.cancel();
        if (response.status===401 || response.status===403) throw new HttpError(502,'智谱拒绝了凭据，请在系统设置核对 API Key 和模型权限');
        if (response.status===429) throw new HttpError(503,'智谱当前限流或额度不足，请检查账号额度后重试');
        throw new HttpError(502,'智谱未完成请求，请核对模型名称和服务状态');
      }
      const result=await parseModelResponse(response,true);
      const actualModel=typeof result.model==='string' && /^[\w.-]{1,120}$/.test(result.model) ? result.model : model;
      return {...result,model:actualModel};
    } catch (error) {
      if (error instanceof HttpError) throw error;
      throw transportFailure(error,deadline,receivedHeaders);
    }
  };
}
