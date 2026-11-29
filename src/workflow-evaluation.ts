import {articleLocale} from '../admin/service-links.js';
import {expect} from './errors.ts';
import type {Block} from './intake-parse.ts';
import {sourceMediaItem} from './source-media.ts';
import type {WorkflowGraph,WorkflowNode} from './workflow-definition.ts';

type PathEntry={id:string,type:WorkflowNode['type'],label:string,port?:'true'|'false'};
export type WorkflowTrace={workflowRevision:number;workflowPath:PathEntry[]};

function documentFacts(blocks:Block[]) {
  const media=blocks.map(sourceMediaItem);
  const content=blocks.filter(block=>block.kind==='paragraph'||block.kind==='heading');
  const language=articleLocale({},content.length?content:blocks);
  return {hasImage:media.some(item=>item?.kind==='image'),
    hasVideo:media.some(item=>item?.kind==='video'||item?.kind==='video-page'),
    isEnglish:language==='en',isChinese:language==='zh'};
}

/** Both the preview and GLM dispatch walk the same validated, single-path program. */
export function evaluateWorkflow(graph:WorkflowGraph,blocks:Block[]) {
  const nodes=new Map(graph.nodes.map(node=>[node.id,node]));
  const instructions:string[]=[],path:PathEntry[]=[];
  const seen=new Set<string>();
  let facts:ReturnType<typeof documentFacts>|undefined;
  let current:WorkflowNode|undefined=graph.nodes.find(node=>node.type==='start');
  while(current) {
    expect(!seen.has(current.id),422,'生成编排中存在循环连接');
    seen.add(current.id);
    const entry:PathEntry={id:current.id,type:current.type,label:current.label};
    path.push(entry);
    if(current.type==='output')return {path,instructions};
    if(current.type==='instruction')instructions.push(current.config.text);
    if(current.type==='condition'){
      facts??=documentFacts(blocks);
      entry.port=facts[current.config.test]?'true':'false';
    }
    const next=graph.edges.find(edge=>edge.from===entry.id&&edge.port===(entry.port??'next'));
    current=next?nodes.get(next.to):undefined;
  }
  throw new Error('生成编排缺少完整的执行路径');
}
