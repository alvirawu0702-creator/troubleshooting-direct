// Read the preserved-order XML nodes from fast-xml-parser. Only paragraph/list/table structure
// travels with a reviewed excerpt; style names and other document metadata stay private.
type Nodes = any[]
export const child=(nodes:Nodes|undefined,tag:string)=>nodes?.find(n=>Object.hasOwn(n,tag))
const val=(nodes:Nodes|undefined,tag:string):string|undefined=>child(nodes,tag)?.[':@']?.['w:val']
export type WordPosition={
  paragraph:number
  headingLevel?:number
  list?:{group:number,level:number,index:number,ordered:boolean}
  cell?:{table:number,row:number,column:number,span:number}
}

function ordinal(n:number,format:string) {
  if(format==='decimal') return String(n)
  if(format==='decimalZero') return String(n).padStart(2,'0')
  if(n<1 || n>3999) return undefined
  if(format==='lowerLetter' || format==='upperLetter') {
    const s=String.fromCharCode(65+(n-1)%26).repeat(Math.ceil(n/26))
    return format==='upperLetter'?s:s.toLowerCase()
  }
  if (format==='upperRoman' || format==='lowerRoman') {
    let result=''
    for(const [value,mark] of [[1000,'M'],[900,'CM'],[500,'D'],[400,'CD'],[100,'C'],[90,'XC'],[50,'L'],[40,'XL'],[10,'X'],[9,'IX'],[5,'V'],[4,'IV'],[1,'I']] as const) {
      while(n>=value){result+=mark;n-=value}
    }
    return format==='upperRoman'?result:result.toLowerCase()
  }
}

export function wordParagraphLayout(numbering:Nodes,styles:Nodes) {
  const abstract=new Map<string,Nodes>(), instances=new Map<string,Nodes>(), styleMap=new Map<string,Nodes>()
  for(const n of child(numbering,'w:numbering')?.['w:numbering'] || []) {
    if(n['w:abstractNum'] && n[':@']?.['w:abstractNumId']) abstract.set(n[':@']['w:abstractNumId'],n['w:abstractNum'])
    if(n['w:num'] && n[':@']?.['w:numId']) instances.set(n[':@']['w:numId'],n['w:num'])
  }
  for(const s of child(styles,'w:styles')?.['w:styles'] || []) {
    if(s['w:style'] && s[':@']?.['w:styleId']) styleMap.set(s[':@']['w:styleId'],s['w:style'])
  }
  type Level={format:string,template?:string,start:number,restart:number,legal:boolean}
  const lists=new Map<string,{group:number,levels:Level[],counts:(number|undefined)[]}>()
  function getList(id:string) {
    const cached=lists.get(id)
    if(cached) return cached
    const instance=instances.get(id)
    const def=abstract.get(val(instance,'w:abstractNumId') || '')
    if(!def || !instance) return
    const levels:Level[]=Array.from({length:9},(_,i)=>{
      const base=def.find(n=>n['w:lvl'] && Number(n[':@']?.['w:ilvl'])===i)?.['w:lvl']
      const override=instance.find(n=>n['w:lvlOverride'] && Number(n[':@']?.['w:ilvl'])===i)?.['w:lvlOverride']
      const level=child(override,'w:lvl')?.['w:lvl'] ?? base
      return {format:val(level,'w:numFmt') || 'decimal',template:val(level,'w:lvlText'),
        start:Number(val(override,'w:startOverride') ?? val(level,'w:start') ?? 0),
        restart:Number(val(level,'w:lvlRestart') ?? i),legal:!!child(level,'w:isLgl') && val(level,'w:isLgl')!=='0'}
    })
    const list={group:lists.size+1,levels,counts:[] as (number|undefined)[]}
    lists.set(id,list)
    return list
  }
  return (paragraph:Nodes,index:number,cell?:WordPosition['cell'])=>{
    const position:WordPosition={paragraph:index,...(cell && {cell})}
    const properties:Nodes[]=[child(paragraph,'w:pPr')?.['w:pPr'] || []]
    let style=val(properties[0],'w:pStyle'), namedHeading:number|undefined
    const seen=new Set<string>()
    while(style && !seen.has(style) && seen.size<30){
      seen.add(style)
      const definition=styleMap.get(style)
      const name=val(definition,'w:name') || style
      const heading=/^(?:heading|标题)\s*([1-9])$/i.exec(name)
      if(heading && !namedHeading) namedHeading=Number(heading[1])
      if(!definition) break
      properties.push(child(definition,'w:pPr')?.['w:pPr'] || [])
      style=val(definition,'w:basedOn')
    }
    const outline=properties.map(p=>val(p,'w:outlineLvl')).find(v=>v!==undefined)
    const heading=outline===undefined?namedHeading:Number(outline)+1
    if(heading && heading>=1 && heading<=9) position.headingLevel=heading
    const numPr=properties.map(p=>child(p,'w:numPr')?.['w:numPr'])
    const id=numPr.map(p=>val(p,'w:numId')).find(v=>v!==undefined)
    const level=Number(numPr.map(p=>val(p,'w:ilvl')).find(v=>v!==undefined) ?? 0)
    const list=id && id!=='0'?getList(id):undefined
    let prefix=''
    if(list && Number.isInteger(level) && level>=0 && level<9) {
      const definition=list.levels[level]
      const index=(list.counts[level] ?? definition.start-1)+1
      if(Number.isSafeInteger(index)) {
        list.counts[level]=index
        for(let i=level+1;i<9;i++) {
          if(list.levels[i].restart===level+1) list.counts[i]=undefined
        }
        position.list={group:list.group,level:level+1,index,ordered:!['bullet','none'].includes(definition.format)}
        if(definition.format==='bullet') prefix='•'
        else if(position.list.ordered && definition.template) {
          let supported=true
          const rendered=definition.template.replace(/%([1-9])/g,(_all:string,raw:string)=>{
            const i=Number(raw)-1
            const label=ordinal(list.counts[i] ?? list.levels[i].start,definition.legal?'decimal':list.levels[i].format)
            if(label===undefined) supported=false
            return label ?? ''
          })
          if(supported) prefix=rendered
        }
      }
    }
    return {position,prefix}
  }
}
