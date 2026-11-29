import type {Db} from './db.ts';
import {expect} from './errors.ts';

export type WorkflowTest='hasImage'|'hasVideo'|'isEnglish'|'isChinese';
type NodeData=
  | {type:'start'|'generate'|'validate'|'output'; config:Record<string,never>}
  | {type:'condition'; config:{test:WorkflowTest}}
  | {type:'instruction'; config:{text:string}};
export type WorkflowNode={id:string;label:string;x:number;y:number} & NodeData;
export type WorkflowEdge={from:string;to:string;port:'next'|'true'|'false'};
export type WorkflowGraph={nodes:WorkflowNode[];edges:WorkflowEdge[]};
export type WorkflowDefinition={revision:number;graph:WorkflowGraph};

const requiredTypes={start:'读取原文',generate:'生成步骤',validate:'校验路径',output:'输出草稿'} as const;
const preGeneration:WorkflowNode['type'][]=['instruction','condition','generate'];
const successors:Record<WorkflowNode['type'],WorkflowNode['type'][]>={
  start:preGeneration,condition:preGeneration,instruction:preGeneration,
  generate:['validate'],validate:['output'],output:[]
};
const portsByType:Record<WorkflowNode['type'],WorkflowEdge['port'][]>={
  start:['next'],condition:['true','false'],instruction:['next'],generate:['next'],validate:['next'],output:[]
};

function object(value:unknown):value is Record<string,unknown> {
  return value!==null && typeof value==='object' && !Array.isArray(value);
}
function identifier(value:unknown):value is string {
  return typeof value==='string' && /^[\w-]{1,64}$/.test(value);
}
function coordinate(value:unknown):value is number {
  return typeof value==='number' && Number.isFinite(value) && value>=0 && value<=10000;
}
function nodeData(type:unknown,config:Record<string,unknown>,label:string):NodeData {
  if(type==='condition'){
    const test=config.test;
    expect(Object.keys(config).length===1 && (test==='hasImage'||test==='hasVideo'||test==='isEnglish'||test==='isChinese'),
      422,'请为「'+label+'」选择有效的判断条件');
    return {type,config:{test}};
  }
  if(type==='instruction'){
    expect(Object.keys(config).length===1 && typeof config.text==='string' && config.text.trim() && config.text.length<=2000,
      422,'「'+label+'」的提示词需要填写 1 至 2000 个字符');
    return {type,config:{text:config.text.trim()}};
  }
  expect(type==='start'||type==='generate'||type==='validate'||type==='output',422,'节点类型无效');
  expect(!Object.keys(config).length,422,'「'+label+'」包含不支持的配置');
  return {type,config:{}};
}
function readNode(input:unknown):WorkflowNode {
  expect(object(input) && identifier(input.id),422,'节点标识无效');
  expect(typeof input.label==='string' && input.label.trim() && input.label.length<=80,422,'节点名称需要填写 1 至 80 个字符');
  expect(coordinate(input.x) && coordinate(input.y),422,'节点超出画布坐标范围');
  expect(object(input.config),422,'节点配置无效');
  const label=input.label.trim();
  return {id:input.id,label,x:input.x,y:input.y,...nodeData(input.type,input.config,label)};
}

export function validateWorkflowGraph(input:unknown):WorkflowGraph {
  expect(object(input) && Array.isArray(input.nodes) && input.nodes.length>=4 && input.nodes.length<=32,
    422,'编排需包含 4 至 32 个节点');
  expect(Array.isArray(input.edges) && input.edges.length<=64,422,'编排最多支持 64 条连线');
  const nodes=input.nodes.map(readNode);
  const byId=new Map(nodes.map(node=>[node.id,node]));
  expect(byId.size===nodes.length,422,'节点标识重复');
  for(const [type,title] of Object.entries(requiredTypes)){
    expect(nodes.filter(node=>node.type===type).length===1,422,'编排必须包含一个「'+title+'」节点');
  }
  const outgoing=new Map(nodes.map(node=>[node.id,new Map<WorkflowEdge['port'],string>()]));
  const edges:WorkflowEdge[]=input.edges.map((edge:unknown)=>{
    expect(object(edge) && identifier(edge.from) && identifier(edge.to),422,'连线的起点或终点无效');
    const from=byId.get(edge.from),to=byId.get(edge.to),port=edge.port;
    expect(from && to,422,'连线引用了不存在的节点');
    expect(port==='true'||port==='false'||port==='next',422,'连线端口无效');
    expect(portsByType[from.type].includes(port),422,'「'+from.label+'」没有对应的输出端口');
    expect(successors[from.type].includes(to.type),422,'连接「'+from.label+'」与「'+to.label+'」会打乱生成、校验和输出顺序');
    const ports=outgoing.get(from.id)!;
    expect(!ports.has(port),422,'「'+from.label+'」的同一出口只能连接一个节点');
    ports.set(port,to.id);
    return {from:from.id,to:to.id,port};
  });
  for(const node of nodes){
    const count=outgoing.get(node.id)!.size;
    expect(count===portsByType[node.type].length,422,'请连接「'+node.label+'」的全部输出端口');
  }
  const active=new Set<string>(),complete=new Set<string>();
  function visit(id:string) {
    if(complete.has(id))return;
    expect(!active.has(id),422,'编排存在循环连线，请检查「'+byId.get(id)!.label+'」');
    active.add(id);
    for(const target of outgoing.get(id)!.values())visit(target);
    active.delete(id);
    complete.add(id);
  }
  visit(nodes.find(node=>node.type==='start')!.id);
  const disconnected=nodes.find(node=>!complete.has(node.id));
  expect(!disconnected,422,'无法从开始节点到达「'+disconnected?.label+'」');
  return {nodes,edges};
}

export async function readWorkflowDefinition(db:Db):Promise<WorkflowDefinition> {
  const {rows}=await db.query<WorkflowDefinition>('SELECT revision,graph FROM admin_workflow_revision ORDER BY revision DESC LIMIT 1');
  expect(rows[0],500,'缺少初始生成编排');
  return rows[0];
}
