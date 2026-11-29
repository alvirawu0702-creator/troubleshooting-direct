import {inheritedTitleJoin} from './flow-title.ts';
import {readFileSync} from 'node:fs';
import type {Queryable} from './db.ts';
import {expect} from './errors.ts';
import {articleLocale,articleTag} from '../admin/service-links.js';
import type {FlowGraph} from './graph.ts';

export const seriesCatalog: ReadonlyArray<{code:string;name:string}>=JSON.parse(
  readFileSync(new URL('./field-guide-series.json',import.meta.url),'utf8').replace(/^\uFEFF/,'')
);
const known = new Set(seriesCatalog.map(series=>series.code));

export function normalizeSeriesCodes(value:unknown):string[] {
  if(value===undefined) return [];
  expect(Array.isArray(value) && value.every(code=>typeof code==='string' && known.has(code)),422,'请选择目录中的产品系列');
  return [...new Set(value as string[])];
}

export function releaseLanguage(summary:{language?:string;title?:string;description?:string},graph:Partial<FlowGraph>) {
  return articleTag(summary.language) || articleTag(graph.language) ||
    articleLocale({...graph,title:graph.title || summary.title,description:graph.description || summary.description});
}

export async function listSeriesFlows(db:Queryable,code:string,language='en') {
  const seriesCode=code.toUpperCase();
  expect(known.has(seriesCode),404,'未找到此产品系列');
  expect(language==='en' || language==='zh',422,'请选择英文或中文');
  // Only legacy or region-tagged snapshots may need full text for classification.
  const {rows}=await db.query(`SELECT f.slug,r.id AS "releaseId",COALESCE(n.title,r.summary->>'title') AS title,
    r.summary->>'description' AS description,r.summary->>'language' AS language,r.graph->>'language' AS "graphLanguage",
    CASE WHEN r.summary->>'language' ~ '^[a-z]{2}$' OR r.graph->>'language' ~ '^[a-z]{2}$' THEN NULL ELSE r.graph END AS graph
    FROM flow f JOIN flow_release r ON r.id=f.active_release_id AND r.flow_id=f.id
    ${inheritedTitleJoin('r')}
    WHERE NOT f.disabled AND r.withdrawn_at IS NULL AND (r.summary->'seriesCodes') @> $1::jsonb
    ORDER BY title,f.slug`,[JSON.stringify([seriesCode])]);
  const flows=rows.filter(row=>releaseLanguage(row,row.graph || {language:row.graphLanguage})===language)
    .map(({slug,releaseId,title})=>({slug,releaseId,title,language}));
  return {seriesCode,language,flows};
}
