import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { crc32 } from 'node:zlib'
import sharp from 'sharp'
import { migrate } from '../src/db.ts'
import { testDb } from './test-db.ts'
import { parseHtml,parseDocx,WORD_PARSER_VERSION } from '../src/intake-parse.ts'
import { createImport, getImport, listImports, prepareImportForGeneration, queueModel, runIntakeJob, setPolicy } from '../src/intake.ts'
import { createMedia, downloadPublicMedia, ownerMediaIds, publicTarget, readMedia } from '../src/media.ts'
import {attachSourceMedia,sourceMediaCatalog} from '../src/source-media.ts'
import {approveSourceMedia,draftMedia,listSourceMedia} from '../src/admin-source-media.ts'
import {initializeLibrary} from '../src/admin-library.ts'
import {resolveStep,resolveStepWithMedia} from '../src/graph.ts'
import {generateKeyPairSync} from 'node:crypto'
import {initializeKnowledge,saveKnowledge,stageKnowledgeImport} from '../src/admin-knowledge.ts'
import {initializeAdminGenerations} from '../src/admin-generations.ts'
import {editArticleDraft} from '../src/admin-library.ts'
import {openAdminSettings} from '../src/admin-settings.ts'
import {presentDraftInstructions} from '../src/admin-rebuild.ts'
import {decide,one,publishDirectly,readable,resolveGraph,submitConfiguredReview} from '../src/flows.ts'
import {listSeriesFlows} from '../src/field-guide-series.ts'
import {syncPublicReleases} from '../src/field-guide-publisher.ts'

// Make an ordinary stored ZIP in memory so import tests exercise the actual .docx reader.
function docx(entries:Record<string,string|Buffer>) {
  const files:Buffer[]=[], table:Buffer[]=[]
  let offset=0
  for (const [key,value] of Object.entries(entries)) {
    const name=Buffer.from(key),data=Buffer.from(value),hash=crc32(data)
    const header=Buffer.alloc(30)
    header.writeUInt32LE(0x04034b50);header.writeUInt16LE(20,4);header.writeUInt32LE(hash,14)
    header.writeUInt32LE(data.length,18);header.writeUInt32LE(data.length,22);header.writeUInt16LE(name.length,26)
    files.push(header,name,data)
    const central=Buffer.alloc(46)
    central.writeUInt32LE(0x02014b50);central.writeUInt16LE(20,4);central.writeUInt16LE(20,6);central.writeUInt32LE(hash,16)
    central.writeUInt32LE(data.length,20);central.writeUInt32LE(data.length,24);central.writeUInt16LE(name.length,28);central.writeUInt32LE(offset,42)
    offset+=header.length+name.length+data.length; table.push(central,name)
  }
  const directory=Buffer.concat(table), end=Buffer.alloc(22), count=Object.keys(entries).length
  end.writeUInt32LE(0x06054b50);end.writeUInt16LE(count,8);end.writeUInt16LE(count,10);end.writeUInt32LE(directory.length,12);end.writeUInt32LE(offset,16)
  return Buffer.concat([...files,directory,end])
}
test('HTML 白名单提取与 DOCX 段落、表格、图片、超链接顺序',async()=>{
  const pasted=await parseHtml('<nav>menu</nav><h2>检查</h2><p>观察<img src="https://example.com/p.png" alt="示意图">然后<a href="https://example.com/video">教程</a></p><script>script</script>')
  assert.deepEqual(pasted.blocks.map(b=>b.text),['检查','观察','示意图','然后','教程'])
  const types='<Types><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>'
  const xml='<w:document><w:body><w:p><w:r><w:t>检查一</w:t></w:r><a:blip r:embed="r1"/></w:p><w:tbl><w:tr><w:tc><w:p><w:t>检查二</w:t><a:blip r:embed="r2"/><w:hyperlink r:id="r3"><w:t>校准教程</w:t></w:hyperlink></w:p></w:tc></w:tr></w:tbl></w:body></w:document>'
  const file=docx({'[Content_Types].xml':types,'word/document.xml':xml,
    'word/media/a.png':Buffer.from([1]),'word/media/b.png':Buffer.from([2]),
    'word/_rels/document.xml.rels':'<Relationships><Relationship Id="r1" Target="media/a.png"/><Relationship Id="r2" Target="media/b.png"/><Relationship Id="r3" TargetMode="External" Target="https://example.org/tutorial"/></Relationships>'})
  const result=await parseDocx(file,async(bytes)=>'asset'+bytes[0])
  assert.deepEqual(result.blocks.map(b=>b.assetId || b.text),['检查一','asset1','检查二','asset2','校准教程'])
  assert.equal(result.blocks[4].url,'https://example.org/tutorial')
  await assert.rejects(()=>parseDocx(Buffer.from('not a word file'),async()=>''),{status:422})
})
test('Word 自动编号、标题和表格列关系可恢复；升级解析生成独立快照并复用原始文件',async t=>{
  const paragraph=(text:string,pr='')=>'<w:p><w:pPr>'+pr+'</w:pPr><w:r><w:t>'+text+'</w:t></w:r></w:p>'
  const numPr='<w:numPr><w:ilvl w:val="0"/><w:numId w:val="7"/></w:numPr>'
  const xml='<w:document><w:body>'+paragraph('仪表记录','<w:pStyle w:val="Style77"/>')+
    paragraph('检查记录',numPr)+paragraph('读取编号',numPr)+
    '<w:tbl><w:tr><w:tc><w:tcPr><w:gridSpan w:val="2"/></w:tcPr>'+paragraph('观察是否完整')+'</w:tc><w:tc>'+paragraph('完整则继续')+'</w:tc></w:tr></w:tbl></w:body></w:document>'
  const file=docx({'[Content_Types].xml':'<Types><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>',
    'word/document.xml':xml,'word/styles.xml':'<w:styles><w:style w:styleId="Style77"><w:name w:val="自定义标题"/><w:pPr><w:outlineLvl w:val="1"/></w:pPr></w:style></w:styles>',
    'word/numbering.xml':'<w:numbering><w:abstractNum w:abstractNumId="2"><w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="第%1步"/></w:lvl></w:abstractNum><w:num w:numId="7"><w:abstractNumId w:val="2"/><w:lvlOverride w:ilvl="0"><w:startOverride w:val="3"/></w:lvlOverride></w:num></w:numbering>'})
  const dir=await mkdtemp(join(tmpdir(),'word-snapshot-'))
  const db=await testDb()
  t.after(async()=>{await db.close();await rm(dir,{recursive:true,force:true})})
  delete process.env.S3_BUCKET
  process.env.OBJECT_DIR=dir
  await migrate(db)
  const old=await createImport(db,'operator',{kind:'docx',title:'Word 样本',contentBase64:file.toString('base64')})
  const oldBlocks=[{id:'b1',kind:'paragraph',text:'旧快照'}]
  await db.query("UPDATE knowledge_imports SET state='ready',blocks=$2,parser_version='1.1' WHERE id=$1",[old.id,JSON.stringify(oldBlocks)])
  const prepared=await prepareImportForGeneration(db,old.id,'editor')
  assert.ok(prepared.jobId);assert.notEqual(prepared.id,old.id)
  assert.deepEqual(await prepareImportForGeneration(db,old.id,'another-editor'),prepared)
  await runIntakeJob(db,'import',prepared,undefined,false)
  const fresh=await getImport(db,prepared.id)
  assert.deepEqual(await prepareImportForGeneration(db,old.id,'editor'),{id:fresh.id})
  assert.deepEqual(await prepareImportForGeneration(db,fresh.id,'editor'),{id:fresh.id})
  assert.deepEqual((await listImports(db)).map(i=>i.id),[old.id])
  assert.deepEqual((await getImport(db,old.id)).blocks,oldBlocks)
  assert.equal(fresh.parser_version,WORD_PARSER_VERSION)
  assert.deepEqual(fresh.blocks.map((b:any)=>b.text),['仪表记录','第3步 检查记录','第4步 读取编号','观察是否完整','完整则继续'])
  assert.equal(fresh.blocks[0].kind,'heading');assert.equal(fresh.blocks[0].word.headingLevel,2)
  assert.deepEqual(fresh.blocks[1].word.list,{group:1,level:1,index:3,ordered:true})
  assert.deepEqual(fresh.blocks[3].word.cell,{table:1,row:1,column:1,span:2})
  assert.deepEqual(fresh.blocks[4].word.cell,{table:1,row:1,column:3,span:1})
})

test('原视频封面随导入保留，独立插图不能当作视频封面',async()=>{
  const html=await parseHtml('<video poster="https://cdn.example.org/cover.jpg" src="https://cdn.example.org/clip.mp4"></video>')
  const item=sourceMediaCatalog(html.blocks)[0]
  assert.equal(item.posterUrl,'https://cdn.example.org/cover.jpg')
  const clip='<w:drawing><a:videoFile r:link="vid"/></w:drawing>'
  const file=docx({'[Content_Types].xml':'<Types><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>',
    'word/document.xml':'<w:document><w:body><w:p><w:drawing><a:blip r:embed="cover"/><a:videoFile r:link="vid"/></w:drawing></w:p><w:p>'+clip+'</w:p></w:body></w:document>',
    'word/_rels/document.xml.rels':'<Relationships><Relationship Id="cover" Target="media/cover.png"/><Relationship Id="vid" TargetMode="External" Target="https://cdn.example.org/clip.mp4"/></Relationships>',
    'word/media/cover.png':Buffer.from('image')})
  const {blocks}=await parseDocx(file,async()=> 'cover-id')
  assert.deepEqual(sourceMediaCatalog(blocks).filter(i=>i.kind==='video').map(i=>i.posterAssetId),['cover-id',undefined])
})

test('原文视频链接、内嵌视频和步骤插图各自定位，原图授权并生成独立的车主版本',async t=>{
  const p=(body:string)=>'<w:p>'+body+'</w:p>'
  const run=(value:string)=>'<w:r><w:t>'+value+'</w:t></w:r>'
  const file=docx({'[Content_Types].xml':'<Types><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>',
    'word/document.xml':'<w:document><w:body>'+p(run('Step 1: Read the dashboard'))+p('<w:hyperlink r:id="r1">'+run('Video guide')+'</w:hyperlink>')+
      p(run('Step 2: Check the label'))+p('<a:blip r:embed="r2"/>')+p('<a:videoFile r:link="r4"/>')+p('<w:hyperlink r:id="r3">'+run('How to buy spare parts')+'</w:hyperlink>')+'</w:body></w:document>',
    'word/_rels/document.xml.rels':'<Relationships><Relationship Id="r1" TargetMode="External" Target="https://example.org/demo.mp4"/><Relationship Id="r2" Target="media/a.png"/><Relationship Id="r3" TargetMode="External" Target="https://example.org/shop"/><Relationship Id="r4" Target="media/b.mp4"/></Relationships>',
    'word/media/a.png':Buffer.from('img'),'word/media/b.mp4':Buffer.from('clip')})
  const dir=await mkdtemp(join(tmpdir(),'source-media-'))
  delete process.env.S3_BUCKET
  process.env.NODE_ENV='test';process.env.OBJECT_DIR=dir
  const db=await testDb()
  t.after(async()=>{await db.close();await rm(dir,{recursive:true,force:true})})
  await migrate(db);await initializeLibrary(db)
  const image=await sharp({create:{width:4,height:4,channels:3,background:'white'}}).png().toBuffer()
  const internal=await createMedia(db,'author',{contentBase64:image.toString('base64'),audience:'internal',alt:'步骤图片',filename:'a.png',rights:''})
  const {blocks}=await parseDocx(file,async(_,name)=>name==='a.png'?internal.id:'embedded-video')
  assert.deepEqual(sourceMediaCatalog(blocks).map(m=>[m.blockId,m.kind]),[['b2','video'],['b4','image'],['b5','video']])
  const html=await parseHtml('<h2>观察</h2><video controls><source src="https://example.org/movie.mp4"></video>')
  assert.equal(sourceMediaCatalog(html.blocks)[0].url,'https://example.org/movie.mp4')
  const step=(id:string,block:string)=>({id,kind:'step',actor:'owner',scope:'general',title:id,body:id,evidence:{blockId:block,quote:id},actions:[{id:id+'-ticket',type:'ticket',label:'报修'}]})
  const flow={entry:'s1',steps:[step('s1','b1'),step('s2','b3')],gaps:[],service:{ticket:'https://example.org/ticket',store:'https://example.org/store'}}
  const graph=attachSourceMedia(flow,blocks)
  assert.deepEqual(graph.steps[0].supplements,[{url:'https://example.org/demo.mp4',title:'Video guide',kind:'video'}])
  assert.deepEqual(graph.steps[1].media.map((m:any)=>m.assetId),[internal.id,'embedded-video'])
  const ambiguous=attachSourceMedia({steps:[step('a','b1'),step('b','b1')],gaps:[]},blocks)
  assert.ok(ambiguous.gaps.some((m:string)=>m.includes('b2') && m.includes('对应步骤')))
  assert.ok(ambiguous.steps.every((s:any)=>!s.media && !s.supplements))
  assert.equal(graph.steps[1].supplements,undefined)
  assert.ok(graph.gaps.some((s:string)=>s.includes('b4') && s.includes('授权')))
  assert.equal(resolveStep(graph,[]).supplements?.[0].kind,'video')
  const editor={tenant:'org',id:'author'}
  await db.query("INSERT INTO auth_members VALUES ('org','author',ARRAY['editor'],true)")
  await db.query("INSERT INTO knowledge_imports(id,created_by,request_key,kind,title,source_key,source_hash,filename,state,blocks) VALUES('src','author','key','docx','示例','test','test','1.docx','ready',$1)",[JSON.stringify(blocks)])
  await db.query("INSERT INTO flow(id,slug,service_links) VALUES('flow','media','{}')")
  await db.query("INSERT INTO draft(id,flow_id,source_id,owner_id,graph) VALUES('draft','flow','src','author',$1)",[JSON.stringify(graph)])
  await db.query("INSERT INTO local_admin_generations(request_key,request_hash,source_id,method,draft_id,actor_id,tenant_key) VALUES('key','hash','src','local','draft','author','org')")
  assert.equal((await draftMedia(db,'draft',internal.id,editor)).mime,'image/png')
  await assert.rejects(listSourceMedia(db,'draft',{tenant:'other',id:'author'}),{status:404})
  await assert.rejects(approveSourceMedia(db,'draft',{blockId:'b4',rights:' '},editor),{status:422})
  const approved=await approveSourceMedia(db,'draft',{blockId:'b4',rights:'模拟展示授权'},editor)
  assert.notEqual(approved.assetId,internal.id)
  assert.equal((await readMedia(db,approved.assetId,true)).mime,'image/webp')
  const publicGraph={...graph,entry:'s2'}
  const resolve=()=>resolveStepWithMedia(publicGraph,[],refs=>ownerMediaIds(db,refs))
  assert.deepEqual((await resolve()).media,[])
  graph.steps[1].media[0].assetId=approved.assetId
  assert.deepEqual((await resolve()).media,[{assetId:approved.assetId,required:false,alt:'原文插图',kind:'image'}])
  assert.equal((await listSourceMedia(db,'draft',editor)).find(m=>m.blockId==='b4')?.ownerAssetId,approved.assetId)
  assert.equal((await approveSourceMedia(db,'draft',{blockId:'b4',rights:'模拟展示授权'},editor)).assetId,approved.assetId)
})
test('Word 知识两次修订经直接发布与技术审核发布，原图、内嵌视频及外部视频跟随各自的冻结版本',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'kb-publication-')),db=await testDb()
  const prior=process.env.OBJECT_DIR,bucket=process.env.S3_BUCKET
  process.env.OBJECT_DIR=dir;delete process.env.S3_BUCKET
  t.after(async()=>{
    if(prior===undefined)delete process.env.OBJECT_DIR;else process.env.OBJECT_DIR=prior
    if(bucket!==undefined)process.env.S3_BUCKET=bucket
    await db.close();await rm(dir,{recursive:true,force:true})
  })
  await migrate(db);await initializeLibrary(db);await initializeKnowledge(db)
  const author={tenant:'example-org',id:'writer'}
  await db.query("INSERT INTO auth_members VALUES('example-org','writer',ARRAY['admin'],true),('example-org','reviewer',ARRAY['reviewer'],true)")
  await db.query("INSERT INTO admin_approval_settings VALUES('example-org','any',$1,1)",[JSON.stringify([{id:'reviewer',name:'Reviewer'}])])
  const png=await sharp({create:{width:8,height:8,channels:3,background:'black'}}).png().toBuffer()
  // A synthetic ISO media container with a video track exercises format detection and byte preservation.
  function box(type:string,...parts:Buffer[]) {
    const payload=Buffer.concat(parts),header=Buffer.alloc(8)
    header.writeUInt32BE(8+payload.length);header.write(type,4);return Buffer.concat([header,payload])
  }
  const track=Buffer.alloc(84),handler=Buffer.alloc(12)
  track.writeUInt32BE(16*65536,76);track.writeUInt32BE(16*65536,80);handler.write('vide',8)
  const mp4=Buffer.concat([box('ftyp',Buffer.from('isom0000')),box('moov',box('trak',box('tkhd',track),box('mdia',box('hdlr',handler)))),box('mdat',Buffer.from([0]))])
  const external='https://example.invalid/guide.mp4'
  const p=(xml:string)=>'<w:p>'+xml+'</w:p>',line=(s:string)=>p('<w:r><w:t>'+s+'</w:t></w:r>')
  const file=docx({'[Content_Types].xml':'<Types><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>',
    'word/document.xml':'<w:document><w:body>'+line('Step 1: Read the display')+line('Observe the sample indicator.')+p('<a:blip r:embed="photo"/>')+p('<a:videoFile r:link="movie"/>')+
      p('<w:hyperlink r:id="clip"><w:r><w:t>Video guide</w:t></w:r></w:hyperlink>')+line('If the code remains, submit a support ticket.')+'</w:body></w:document>',
    'word/_rels/document.xml.rels':'<Relationships><Relationship Id="photo" Target="media/board.png"/><Relationship Id="movie" Target="media/board.mp4"/><Relationship Id="clip" TargetMode="External" Target="'+external+'"/></Relationships>',
    'word/media/board.png':png,'word/media/board.mp4':mp4})
  const imp=await stageKnowledgeImport(db,author,{kind:'docx',filename:'sample.docx',contentBase64:file.toString('base64')})
  const first=await saveKnowledge(db,author,undefined,{...imp,title:'Test dashboard guide',category:'Error Code'})
  const runs=await initializeAdminGenerations(db,openAdminSettings(dir))
  const start={knowledgeId:first.id,method:'local'}
  const initial=await runs.submit({...start,knowledgeRevision:1,requestKey:'first'},author,false)
  const items=await listSourceMedia(db,initial.id,author)
  const privateItems=items.filter(x=>x.assetId)
  assert.deepEqual(privateItems.map(x=>x.kind),['image','video'])
  assert.deepEqual(initial.graph.steps[0].media.map((m:any)=>m.assetId),privateItems.map(m=>m.assetId))
  assert.equal(initial.graph.steps[0].supplements[0].url,external)
  const direct=await publishDirectly(db,initial.id,author.id,author.tenant,initial.revision,presentDraftInstructions)
  const publicFirst=await readable(db,direct.releaseId)
  assert.deepEqual((await resolveGraph(db,publicFirst.graph,[])).media,[])
  const second=await saveKnowledge(db,author,first.id,{...first,title:'Updated dashboard guide',body:first.body.replace('sample indicator','revised indicator')})
  const revised=await runs.submit({...start,knowledgeRevision:2,flowId:initial.flow_id,requestKey:'second'},author,false)
  assert.equal(revised.source_id,second.sourceId);assert.notEqual(revised.source_id,initial.source_id)
  const graph=revised.graph,entry=graph.steps.find((s:any)=>s.id===graph.entry)
  const publicIds:string[]=[]
  for(const item of privateItems) {
    assert.deepEqual((await draftMedia(db,revised.id,item.assetId!,author)).bytes,item.kind==='image'?png:mp4)
    const approved=await approveSourceMedia(db,revised.id,{blockId:item.blockId,rights:'Fixture owned by test'},author)
    publicIds.push(approved.assetId)
    entry.media.find((m:any)=>m.assetId===item.assetId).assetId=approved.assetId
    entry.bodyLayout.find((part:any)=>part.assetId===item.assetId).assetId=approved.assetId
  }
  graph.seriesCodes=['K135']
  const edited=await editArticleDraft(db,revised.id,{revision:revised.revision,graph},author)
  const pending=await submitConfiguredReview(db,edited.id,author.id,author.tenant,edited.revision,presentDraftInstructions)
  assert.equal((await one(db,'SELECT count(*)::int AS n FROM job WHERE kind=$1 AND payload->>\'reviewId\'=$2',['notify',pending.id])).n,1)
  assert.equal((await decide(db,pending.id,'reviewer',{decision:'approved',revision:edited.revision},author.tenant)).state,'published')
  const listing=await listSeriesFlows(db,'K135','en')
  assert.deepEqual(listing.flows.map(x=>x.title),['Updated dashboard guide'])
  const published=await readable(db,listing.flows[0].releaseId),step=await resolveGraph(db,published.graph,[])
  assert.match(step.body,/revised indicator/);assert.deepEqual(step.media.map(x=>x.assetId),publicIds)
  assert.equal(step.supplements?.[0].url,external)
  assert.match((await resolveGraph(db,(await readable(db,direct.releaseId)).graph,[])).body,/sample indicator/)
  const origin='https://fixture.invalid',uploads=new Map<string,Buffer>();let catalog:any
  t.mock.method(globalThis,'fetch',async (url:string,init:RequestInit)=>{
    if(url===origin+'/_melody/state')return Response.json({sequence:catalog?.sequence??-1,readerVersion:2,catalogReaderVersion:catalog?.readerVersion??0})
    if(url.startsWith(origin+'/_melody/assets/')) {
      if(init.method==='HEAD')return new Response(null,{status:404})
      assert.equal(init.method,'PUT');uploads.set(url.split('/').at(-1)!,Buffer.from(init.body as Uint8Array))
    }else {assert.equal(url,origin+'/_melody/catalog');catalog=JSON.parse(Buffer.from(init.body as Uint8Array).toString())}
    return Response.json({})
  })
  const publisher={origin,privateKey:generateKeyPairSync('ed25519').privateKey.export({type:'pkcs8',format:'pem'}).toString()}
  await syncPublicReleases(db,publisher)
  const active=catalog.releases.find((r:any)=>r.active)
  assert.equal(active.id,published.id);assert.equal(active.summary.title,second.title)
  assert.deepEqual(new Set(Object.keys(catalog.assets)),new Set(publicIds))
  for(const item of privateItems)assert.ok(!JSON.stringify(catalog).includes(item.assetId!))
  assert.deepEqual(uploads.get(catalog.assets[publicIds[1]].hash),mp4)
  assert.equal(catalog.assets[publicIds[0]].mime,'image/webp')
  const siteStep=resolveStep(active.graph,[],new Set(publicIds))
  assert.deepEqual(siteStep.media,step.media);assert.deepEqual(siteStep.supplements,step.supplements);assert.deepEqual(siteStep.bodyLayout,step.bodyLayout)
  const before=catalog,rawReleases=()=>db.query('SELECT id,summary,graph,summary_hash,graph_hash FROM flow_release WHERE flow_id=$1 ORDER BY id',[initial.flow_id])
  const frozen=(await rawReleases()).rows
  const renamed=await saveKnowledge(db,author,first.id,{...second,title:'Dashboard display troubleshooting'})
  for(const released of [direct.releaseId,published.id]) {
    const current=await readable(db,released)
    assert.equal(current.graph.title,renamed.title);assert.equal(current.summary.title,renamed.title)
  }
  assert.deepEqual((await listSeriesFlows(db,'K135','en')).flows,[{...listing.flows[0],title:renamed.title}])
  await syncPublicReleases(db,publisher)
  assert.ok(catalog.sequence>before.sequence)
  assert.deepEqual(catalog.releases,before.releases.map((r:any)=>({...r,summary:{...r.summary,title:renamed.title}})))
  assert.deepEqual((await rawReleases()).rows,frozen)
})

test('隔离下载核验所有目标和重定向，重试重新解析，私网目的没有连接',async()=>{
  const connections:string[]=[]
  let addresses=['93.184.216.34']
  const verify=(url:URL)=>publicTarget(url,(async(host:string)=>host==='public.example'?addresses.map(address=>({address,family:4})):[{address:'10.0.0.2',family:4}]) as any)
  const request=async(_url:URL,pinned:{address:string})=>{
    connections.push(pinned.address)
    return Object.assign(Readable.from([]),{statusCode:302,headers:{location:'https://private.example/img.png'}}) as any
  }
  await assert.rejects(()=>downloadPublicMedia('https://private.example/a',verify,request),{status:422})
  await assert.rejects(()=>downloadPublicMedia('https://public.example/a',verify,request),{status:422})
  addresses=['10.0.0.1']
  await assert.rejects(()=>downloadPublicMedia('https://public.example/a',verify,request),{status:422})
  assert.deepEqual(connections,['93.184.216.34'])
  for(const host of ['127.0.0.1','169.254.169.254','[::1]','[::ffff:10.0.0.1]']) {
    await assert.rejects(()=>publicTarget(new URL('http://'+host)),{status:422})
  }
})
test('重投不重复导入，模型仅收核准并脱敏片段，撤销策略后执行和重试不会发出',async()=>{
  const directory=await mkdtemp(join(tmpdir(),'intake-test-'))
  // This test uses local objects even when a developer shell has production storage settings.
  delete process.env.S3_BUCKET
  process.env.NODE_ENV='test'
  process.env.OBJECT_DIR=directory
  process.env.BAILIAN_REGION='beijing';process.env.BAILIAN_POLICY_VERSION='settings-1'
  const db=await testDb()
  try {
    await migrate(db)
    const content='请观察仪表状态。联系人：张某，13800138000，车架号 LHJPCJ383D0012345，https://secret.internal/a。'
    const body={title:'导入验收',kind:'text',content,requestKey:'upload'}
    const created=await createImport(db,'test-editor',body)
    assert.deepEqual(await createImport(db,'test-editor',body),created)
    await runIntakeJob(db,'import',created)
    assert.equal((await getImport(db,created.id)).blocks[0].text,content)
    const policy={enabled:true,region:'beijing',settingsVersion:'settings-1',accountReview:'测试配置已复核',blocks:[{id:'b1',excerpts:[content]}]}
    await assert.rejects(setPolicy(db,created.id,'test-admin',policy,'org'),{status:403})
    assert.equal((await db.query('SELECT import_id FROM knowledge_policies WHERE import_id=$1',[created.id])).rows.length,0)
    await db.query("INSERT INTO auth_members VALUES ('org','test-admin',ARRAY['admin'],true)")
    await setPolicy(db,created.id,'test-admin',policy,'org')
    const g=await queueModel(db,created.id,'test-editor',{requestKey:'model-1'})
    let calls=0
    const model=async(_url:string,blocks:{id:string,text:string}[])=>{
      calls++
      assert.doesNotMatch(JSON.stringify(blocks),/13800138000|LHJPCJ383D0012345|secret.internal|张某/)
      return {suggestion:{title:'观察',description:'观察仪表状态',applicability:'测试',entry:'s',gaps:[],steps:[{id:'s',kind:'stop',actor:'owner',scope:'general',body:'请观察仪表状态。',title:'观察',evidence:{blockId:'b1',quote:'请观察仪表状态。'},actions:[]}]}}
    }
    await runIntakeJob(db,'model',g,model)
    assert.equal((await getImport(db,created.id)).generations[0].state,'ready')
    const later=await queueModel(db,created.id,'test-editor',{requestKey:'model-2'})
    await setPolicy(db,created.id,'test-admin',{enabled:false},'org')
    for (let i=0;i<2;i++) assert.equal((await runIntakeJob(db,'model',later,model)).state,'blocked')
    assert.equal(calls,1)
    // Store an authorized copy; removing/changing its backing bytes pauses operations.
    const image=await sharp({create:{width:4,height:4,channels:3,background:'white'}}).png().toBuffer()
    const metadata={filename:'操作图.png',rights:'测试授权',alt:'操作图',contentBase64:image.toString('base64')}
    const falseVideo=Buffer.from([0,0,0,16,...Buffer.from('ftypisom'),0,0,0,0])
    await assert.rejects(()=>createMedia(db,'ed',{...metadata,audience:'owner',contentBase64:falseVideo.toString('base64')}),{status:422})
    const privateVersion=await createMedia(db,'ed',{...metadata,audience:'internal'})
    await assert.rejects(()=>readMedia(db,privateVersion.id,true),{status:404})
    const publicVersion=await createMedia(db,'ed',{sourceAssetId:privateVersion.id,audience:'owner',rights:'测试授权',alt:'操作图'})
    const published=await readMedia(db,publicVersion.id,true)
    assert.equal(published.mime,'image/webp')
    assert.equal((await sharp(published.bytes).metadata()).width,4)
    const refs=[{assetId:publicVersion.id}]
    assert.equal((await ownerMediaIds(db,refs)).size,1)
    await writeFile(join(directory,'owner',publicVersion.sha256,'original'),'changed')
    assert.equal((await ownerMediaIds(db,refs)).size,0)
    assert.equal((await getImport(db,created.id)).blocks[0].text,content)
  } finally {await db.close();await rm(directory,{recursive:true,force:true})}
})





