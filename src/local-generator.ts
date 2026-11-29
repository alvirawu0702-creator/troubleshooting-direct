import { HttpError, nonempty } from './errors.ts';
import type { Action, Evidence, Facts, FlowGraph, Step } from './graph.ts';
import { preflight } from './graph.ts';
import {applyDocumentRules,documentIndex} from './document-rules.ts';
import type { Block } from './intake-parse.ts';
import {sourceMediaItem} from './source-media.ts';
import {attachDocumentInstructions} from './step-instructions.ts';
import {completionDestination,sourceCompletionBranches,applySourceCompletions} from './source-completion.ts';
import {articleLocale,serviceCopy} from '../admin/service-links.js';
import {documentCopy} from './document-copy.ts';

type Branch = { label:string; destination:string; block:Block; original:string };
type Section = {
  first:Block; title:string; number?:string; structured:boolean;
  text:Block[]; media:Block[]; branches:Branch[]; sourceIds:Set<string>;
};
type DraftStep = Step & {sourceBlockIds:string[]};

const service = {ticket:'https://service.invalid/ticket',store:'https://service.invalid/store'};
const numeral = '[0-9一二三四五六七八九十百零〇两]+';
const numberPattern = new RegExp('^(?:步骤\\s*('+numeral+')\\s*[：:、.．)）-]?\\s*|第\\s*('+numeral+')\\s*步\\s*[：:、.．)）-]?\\s*|[（(]('+numeral+')[）)]\\s*|('+numeral+')[.．、)）]\\s*)(.+)$','u');
const routePattern = /^(?:[-•]\s*)?(.{1,100}?)\s*(?:→|->|=>|⇒|：(?=\s*(?:转到|跳到|进入步骤|转售后|提交工单|查找门店)))\s*(.+)$/u;
// Recognize prose only when it contains both an explicit condition and a routing verb.
const conditionalRoute=/^(?:如果|若|如|当)\s*(.+?)(?:时)?(?:[，,；;]\s*(?:则)?|\s*则)\s*((?:转到|转至|跳转到|跳到|进入步骤|提交工单|查找门店|转售后|联系售后|停止排障).*)$/u;
const englishRoute=/^(?:[•*-]\s*)?(?:if|when)\s+(.+?),\s*(?:please\s+)?((?:(?:continue|proceed|go) to|submit (?:a |the )?(?:service |support |repair )?ticket|contact (?:customer |technical )?support|(?:visit|find) (?:a |the )?(?:service center|store))\b.*)$/iu;
const serviceStop = /^(?:(?:请)?(?:停止(?:自助)?排障|停止(?:检查)?)(?:(?:并|，|、|\/)\s*)?)?(?:转(?:交)?售后|联系售后(?:服务)?|售后服务|售后)$|^(?:请)?停止(?:(?:自助)?排障|检查)?$/u;

function evidence(block:Block, text=block.text):Evidence {
  return {blockId:block.id,quote:text.slice(0,240)};
}
function heading(block:Block) {
  if (block.kind!=='paragraph' && block.kind!=='heading') return;
  const numbered=numberPattern.exec(block.text);
  if (numbered) return {title:numbered[5].trim(),number:numbered.slice(1,5).find(Boolean)};
  const english=/^step\s+(\d+)\s*[:.)-]\s*(.+)$/i.exec(block.text);
  if (english) return {title:english[2].trim(),number:english[1]};
  if (block.kind==='heading') return {title:block.text,number:undefined};
}
function branches(block:Block):Branch[] {
  if (block.kind!=='paragraph') return [];
  const clauses=block.text.split(/[；;]/u).map(s=>s.trim()).filter(Boolean);
  const out:Branch[]=[];
  for (const clause of clauses) {
    const m=routePattern.exec(clause) ?? conditionalRoute.exec(clause) ?? englishRoute.exec(clause);
    if (!m) return [];
    out.push({label:m[1].trim(),destination:m[2].trim(),block,original:clause});
  }
  return out;
}
function normalizeTarget(value:string) {
  return value.trim().replace(/^(?:(?:continue|proceed|go) to\s+(?:the\s+)?|(?:转到|跳转到|跳到|前往|转至|进入)\s*)/iu,'')
    .replace(/[。.!！]+$/u,'').replace(/^[「“《](.+)[」”》]$/u,'$1').trim();
}
function describe(title:string) {
  return title.length>65 ? title.slice(0,64)+'…' : title;
}
function fallbackTitle(block:Block) {
  return describe(block.text.split(/[。；;]/u,1)[0]?.trim() || block.text || '原文素材');
}

/** Extract author-specified destinations and retain uncertain transitions for editing. */
export function generateLocalDraft(title:string,blocks:Block[]):FlowGraph {
  const name=nonempty(title,'title',200);
  const language=articleLocale({title:name},blocks);
  const copy=serviceCopy(language);
  const gaps=new Set<string>();
  const sections:Section[]=[];
  let current:Section|undefined;
  let applicability='',description='';
  const index=documentIndex(blocks);
  const confirmations=new Set(index?.confirmations.flatMap(g=>g.blocks));
  const buying=new Set(index?.purchasingSections);
  let inBuying=false;
  function begin(block:Block,caption:string,structured:boolean,number?:string) {
    if (sections.length>=511) throw new HttpError(422,'提取的步骤过多，请按知识章节分开导入。');
    current={first:block,title:caption,number,structured,text:[],media:[],branches:[],sourceIds:new Set([block.id])};
    sections.push(current);
    return current;
  }
  for (const block of blocks) {
    if(buying.has(block.id)){inBuying=true;continue;}
    if(inBuying && (heading(block) || index?.serviceSections.includes(block.id)))inBuying=false;
    if(inBuying || confirmations.has(block.id))continue;
    if (!block.text && block.kind!=='image') continue;
    if (sourceMediaItem(block) || block.kind==='link') {
      if (!current) {
        gaps.add('原文 '+block.id+' 的素材需要绑定到对应步骤并核对授权。');
        continue;
      }
      current.sourceIds.add(block.id);
      current.media.push(block);
      continue;
    }
    const scope=/^(?:适用范围|适用车型)[：:]\s*(.+)$/u.exec(block.text);
    const intro=/^(?:流程说明|问题表现)[：:]\s*(.+)$/u.exec(block.text);
    // Scope headers only apply globally before the first step; a later restriction belongs to its section.
    if (!current && scope) { applicability=applicability?applicability+'；'+scope[1]:scope[1]; continue; }
    if (!current && intro) { description=description?description+' '+intro[1]:intro[1]; continue; }
    const explicitRoutes=branches(block);
    const routes=explicitRoutes.length ? explicitRoutes : sourceCompletionBranches(block).map(({original,label})=>
      ({block,original,label,destination:/\p{Script=Han}/u.test(block.text)?'排障完成':'Troubleshooting Complete'}));
    if (routes.length && current) {
      current.branches.push(...routes);
      current.sourceIds.add(block.id);
      continue;
    }
    const label=heading(block);
    if (label) {begin(block,label.title,true,label.number);continue;}
    if (!current || !current.structured) begin(block,fallbackTitle(block),false);
    current!.sourceIds.add(block.id);
    current!.text.push(block);
  }
  if (!sections.length) throw new HttpError(422,'没有可生成步骤的文字段落，请加入检查内容或判断问题。');
  if (!applicability) gaps.add('请依据原文补充并核准流程适用范围。');

  const ids=sections.map(s=>'step-'+s.first.id);
  const aliases=new Map<string,number[]>();
  for (const [i,s] of sections.entries()) {
    const keys=new Set([s.title,...(s.number?[s.number,'步骤'+s.number,'第'+s.number+'步','step'+s.number]:[])]);
    for (const key of keys) {
      const normalized=key.toLowerCase().replace(/\s+/gu,'');
      aliases.set(normalized,[...(aliases.get(normalized)??[]),i]);
    }
  }
  let stopEvidence:Evidence|undefined;
  let completionEvidence:Evidence|undefined;
  const steps:DraftStep[]=sections.map((section,index)=>{
    const {first}=section;
    const questions=section.text.filter(b=>/[?？]$/.test(b.text));
    const question=questions.length===1?questions[0].text: /[?？]$/.test(section.title)?section.title:undefined;
    const content=section.text.map(b=>b.text);
    const allText=[section.title,...content].join('\n');
    // Without a model, use an explicit risk marker for ambiguous operations.
    // The actor tag controls the warning; branch extraction uses the source for every step.
    const professional=/专业|内部|工程师|维修人员|维修技师|仅限|拆卸|拆解|短接|校准|骑行|通电|断电|重启|调试|刷写|\b(?:technicians?|professional|disassembl\w*|replac\w*|calibrat\w*)\b/iu.test(allText);
    const readOnlyAction=/^(?:请)?(?:观察|读取|读出|查看|记录|核对)|^(?:please\s+)?(?:observe|read|record|look at|view)\b/iu;
    const observableQuestion=!!question && /显示|记录|观察|读出|看到|看见|标识|报警|编号|\b(?:see|read|display(?:ed)?|alarm|indicator|error code)\b/iu.test(question);
    const observation=(observableQuestion || readOnlyAction.test(section.title)) &&
      section.text.every(b=>b.text===question || readOnlyAction.test(b.text));
    const actor=observation && !professional?'owner':'professional';
    for (const media of section.media.filter(m=>!sourceMediaItem(m)))
      gaps.add('原文 '+media.id+'：确认素材用途、版本和授权后绑定到“'+describe(section.title)+'”。');
    const actions:Action[]=[];
    for (const [j,branch] of section.branches.entries()) {
      const dest=normalizeTarget(branch.destination);
      const bases={id:ids[index]+'-a'+(j+1),label:branch.label,evidence:evidence(branch.block,branch.original)};
      if (/^(?:提交|创建|转)?(?:服务|售后)?工单$|^submit (?:a |the )?(?:service |support |repair )?ticket$/iu.test(dest)) actions.push({...bases,type:'ticket'});
      else if (/^(?:查找|前往|联系|转)?(?:售后)?门店$|^(?:visit|find) (?:a |the )?(?:service center|store)$/iu.test(dest)) actions.push({...bases,type:'store'});
      else if (completionDestination(dest)) {
        completionEvidence??=bases.evidence;
        actions.push({...bases,type:'continue',target:'complete-path'});
      }
      else if (serviceStop.test(dest) || /^contact (?:customer |technical )?support\b/iu.test(dest)) {
        stopEvidence ??= bases.evidence;
        actions.push({...bases,type:'continue',target:'stop-service'});
      } else {
        const matches=aliases.get(dest.toLowerCase().replace(/\s+/gu,''));
        if (matches?.length===1 && matches[0]!==index)
          actions.push({...bases,type:'continue',target:ids[matches[0]]});
        else {
          content.push(branch.original);
          gaps.add('原文 '+branch.block.id+'：请核对“'+branch.label+'”的目标“'+describe(dest)+'”。');
        }
      }
    }
    for (const action of actions) if (action.type==='continue') {
      const fact='answer-'+first.id;
      const observed:Facts = /^(是|有|能|可以|已确认)$/u.test(action.label) ? {[fact]:'confirmed'}
        : /^(否|没有|无|不能)$/u.test(action.label) ? {[fact]:'denied'}
        : /^(未知|无法确认|不能确定|不确定)$/u.test(action.label) ? {[fact]:'unknown'}
        : {['selected-'+action.id]:'confirmed'};
      action.sets=observed;
    }
    if (!actions.length) gaps.add('原文 '+first.id+'：请补充“'+describe(section.title)+'”的答案与去向。');
    return {
      id:ids[index],kind:'step',actor,scope:'general',title:section.title,
      body:content.join('\n') || section.title,question,
      evidence:evidence(first),sourceBlockIds:[...section.sourceIds],actions,
    };
  });
  if (stopEvidence && 'blockId' in stopEvidence)
    steps.push({id:'stop-service',kind:'stop',actor:'owner',scope:'general',title:copy.stop,
      body:copy.stop,evidence:stopEvidence,sourceBlockIds:[stopEvidence.blockId],actions:[]});
  if(completionEvidence && 'blockId' in completionEvidence) {
    const terminal=documentCopy(language);
    steps.push({id:'complete-path',kind:'complete',actor:'owner',scope:'general',title:terminal.complete,
      body:terminal.completed,evidence:completionEvidence,sourceBlockIds:[completionEvidence.blockId],actions:[]});
  }
  const graph={language,title:name,description:description || name,applicability:applicability || copy.scopePending,
    service:{...service},entry:steps[0].id,steps,gaps:[...gaps]};
  if(index)applyDocumentRules(graph,blocks);
  applySourceCompletions(graph,blocks);
  // Report graph defects (e.g. an explicit cycle) as editable draft findings.
  for (const issue of preflight({...graph,gaps:[]},blocks)) {
    const message=(issue.stepId?'步骤 '+issue.stepId+'：':'')+issue.message;
    if (issue.code!=='outlet' && !graph.gaps.includes(message)) graph.gaps.push(message);
  }
  return attachDocumentInstructions(graph,blocks);
}
