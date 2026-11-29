// A title edited on a published flow belongs to that version. Older versions
// and drafts that still inherit a title follow the linked knowledge article.
export function inheritedTitleJoin(version:'d'|'r', flowId = version+'.flow_id') {
  return `LEFT JOIN flow_knowledge_name n ON n.flow_id=${flowId}
    AND (${version}.graph->>'customTitle') IS DISTINCT FROM 'true'`;
}
