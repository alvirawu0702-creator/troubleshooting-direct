import {preflight,type FlowGraph,type Issue} from './graph.ts';

type PathIssue=Issue & {stepId:string,path:string[]};
type PathWarning={code:string,stepId:string,path:string[],message:string};

export function isDraftPathIssue(issue:Issue):issue is PathIssue {
  // An outlet with a witness path is a condition with no available answer. A missing
  // or malformed list of buttons is a structural error reported without a path.
  return !!issue.stepId && Array.isArray(issue.path) && ['missing_fact','outlet','complexity'].includes(issue.code);
}

export function draftPathWarnings(graph:FlowGraph,issues:Issue[]):PathWarning[] {
  const paths=issues.filter(isDraftPathIssue);
  if(!paths.length) return [];
  const steps=new Map(graph.steps.map(step=>[step.id,step.title]));
  const labels=new Map(graph.steps.flatMap(step=>step.actions.map(action=>[action.id,action.label] as const)));
  return paths.map(issue=>{
    const route=issue.path.map(id=>'「'+labels.get(id)+'」('+id+')').join(' → ') || '入口';
    const conditions=Object.entries(issue.expected ?? {}).map(([name,value])=>
      name+'（需要'+(value==='denied'?'已否认':'已确认')+'）').join('、');
    const problem=conditions?'未满足前提 '+conditions:issue.message;
    return {code:issue.code,stepId:issue.stepId,path:issue.path,
      message:'步骤「'+steps.get(issue.stepId)+'」('+issue.stepId+') · 路径 '+route+' · '+problem};
  });
}

// Keep editor-authored gaps intact. Only the server's previous path findings are replaced.
export function refreshDraftPathWarnings(graph:FlowGraph & {pathWarnings?:PathWarning[]},stored:PathWarning[]) {
  const previous=stored.filter(warning=>warning && typeof warning.message==='string' &&
    typeof warning.stepId==='string' && Array.isArray(warning.path));
  if(graph.gaps!==undefined && !Array.isArray(graph.gaps)) {
    graph.pathWarnings=previous;
    return;
  }
  const issues=preflight({...graph,gaps:[]});
  if (issues.some(issue=>issue.code!=='evidence' && !isDraftPathIssue(issue))) {
    // Structural errors can stop the traversal early. Keep the last known diagnostics
    // until the graph can be checked, including when the user saves a partial edit.
    graph.pathWarnings=previous;
    if(Array.isArray(graph.gaps)) {
      for(const warning of previous) if(!graph.gaps.includes(warning.message)) graph.gaps.push(warning.message);
    }
    return;
  }
  const old=new Set(previous.map(warning=>warning.message));
  const warnings=draftPathWarnings(graph,issues);
  const gaps=(graph.gaps || []).filter(message=>!old.has(message));
  graph.gaps=[...new Set([...gaps,...warnings.map(warning=>warning.message)])];
  graph.pathWarnings=warnings;
}
