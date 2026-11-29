import {randomUUID} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';
import {isGraphId,type Action,type Step} from './graph.ts';
import {HttpError} from './errors.ts';

type ToolStep=Step & {gateRole?:string;sourceBlockIds?:string[]};
const products=(step:ToolStep)=>step.actions.filter(a=>a?.type==='purchase');
const config=(list:Action[])=>list.map(({id,...button})=>button);
function toolSource(s:ToolStep|undefined) {
  if (s?.kind==='step' && s.gateRole==='tools' && Array.isArray(s.actions) && Array.isArray(s.sourceBlockIds)
      && s.sourceBlockIds.length && s.sourceBlockIds.every(id=>typeof id==='string' && id.length))
    return JSON.stringify(s.sourceBlockIds);
}

/** One original tool list can guard multiple incoming paths. Compare each edited
 * instance with its own locked revision so one explicit change updates its peers. */
export function syncToolPurchases(previous:ToolStep[],edited:ToolStep[]) {
  const originals=new Map(previous.filter(Boolean).map(s=>[s.id,s]));
  const groups=new Map<string,{step:ToolStep;before:Action[];after:Action[]}[]>();
  const synchronized=new Set<ToolStep>();
  for (const step of edited) {
    const original=originals.get(step?.id),key=toolSource(original);
    if (!original || !key || key!==toolSource(step)) continue;
    const group=groups.get(key)??[];
    group.push({step,before:products(original),after:products(step)});
    groups.set(key,group);
  }
  for (const group of groups.values()) {
    if (group.length<2) continue;
    const changes=group.filter(item=>!isDeepStrictEqual(config(item.before),config(item.after)));
    if (!changes.length) continue;
    const source=changes[0],desired=config(source.after);
    if (changes.some(item=>!isDeepStrictEqual(config(item.after),desired))) {
      throw new HttpError(409,'同一工具清单的多个入口填写了不同的购买配置。请统一这些入口的购买按钮后保存。');
    }
    for (const peer of group) {
      synchronized.add(peer.step);
      if (isDeepStrictEqual(config(peer.after),desired)) continue;
      const copies=source.after.map(button=>{
        const index=source.before.findIndex(b=>b.id===button.id);
        const old=source.before[index];
        // A peer has its own stable action IDs. Match against the source's old
        // list, including when a SKU was renamed or earlier buttons were removed.
        const matching=old && peer.before[index]?.sku===old.sku?peer.before[index]:undefined;
        return {...structuredClone(button),id:matching?.id??'purchase-'+randomUUID()};
      });
      peer.step.actions=[...peer.step.actions.filter(a=>a?.type!=='purchase'),...copies];
    }
  }
  if (!synchronized.size) return;
  const reserved=new Set(['service-ticket','service-store']);
  const retained:Action[]=[],added:Action[]=[];
  for (const step of edited) {
    if (!Array.isArray(step?.actions)) continue;
    if (synchronized.has(step) && step.actions.length>64)
      throw new HttpError(422,'同步购买按钮后步骤将超过 64 个按钮，请减少同一工具清单的商品数量。');
    for (const a of step.actions) {
      if (!a) continue;
      if (a.type!=='purchase' || !synchronized.has(step)) reserved.add(a.id);
      else if (originals.get(step.id)?.actions.some(old=>old?.id===a.id && old.type==='purchase')) retained.push(a);
      else added.push(a);
    }
  }
  // Reserve pre-existing local IDs before assigning IDs to copied or newly
  // submitted links, including clients that pasted a list across two entries.
  for (const a of [...retained,...added]) {
    if (!isGraphId(a.id) || reserved.has(a.id)) a.id='purchase-'+randomUUID();
    reserved.add(a.id);
  }
}
