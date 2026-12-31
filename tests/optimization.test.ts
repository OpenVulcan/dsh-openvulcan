import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { syncBuiltinESMExports } from 'node:module'
import fs from 'node:fs/promises'
import { appendFileSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, parse } from 'node:path'
import { SESSION_FORMAT_VERSION, KNOWN_SESSION_EVENT_TYPES, isSurfaceEligibleType } from '@deepseek-ai/dsh-session'
import { ZstdFrames } from '../packages/optimization/frames.ts'
import { inventory, jsonlRoot } from '../packages/optimization/inventory.ts'
import { promisify } from 'node:util'
import { constants, zstdCompress, zstdCompressSync } from 'node:zlib'
import { InvalidLog, LogScanner } from '../packages/optimization/scanner.ts'
import { analyzeFile as analyze } from '../packages/optimization/reader.ts'
import { AnalysisService } from '../packages/optimization/service.ts'
import { diskTotals } from '../packages/optimization/contracts.ts'

const line = (value: unknown) => JSON.stringify(value)+'\n'
const bytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value))
const format = {version:SESSION_FORMAT_VERSION,knownTypes:KNOWN_SESSION_EVENT_TYPES}
const analyzeFile = (source:Parameters<typeof analyze>[0],progress:Parameters<typeof analyze>[1])=>
  analyze(source,progress,format)
const metadata = {type:'session',id:'sid',version:format.version,createdAt:10,isSeeded:false,delegationDepth:0}
const header = line(metadata)
const event = (seq:number, data:{type:string;[key:string]:unknown}) =>
  line({...(isSurfaceEligibleType(data.type) && {surfaceOp:'append'}),...data,seq,time:0})
const userFields = {id:'u',role:'user'}
const title = event(0,{type:'session/title',data:{title:'标题 "A" 🌸'}})
const image = {type:'image',data:'test-image'}
const file = {type:'file',name:'文件.txt',ref:'abc'}
const call = {type:'tool-call',arguments:'{"type":"image"}'}
const reasoning = {text:'thoughts',type:'reasoning'}
const text = {type:'text',text:'带换行的\n消息 "quote" \\ \u0000'}
const stream = [{type:'data',content:[image,reasoning]},false,true,0,null,-1.3e-15]
const user = event(1,{data:{...userFields,source:{kind:'user'},content:[image,text]},type:'user/message'})
const assistant = event(2,{type:'assistant/message',data:{message:{id:'a',role:'assistant',source:{kind:'model',provider:'p',model:'m'},content:[call,text,reasoning]},stream}})
const tool = event(3,{type:'tool/call',data:{arguments:JSON.stringify({content:[image]})}})
const result = event(4,{type:'tool/result',data:{meta:{message:{content:[image]}},message:{id:'t',role:'tool',toolCallId:'c',source:{kind:'tool',callId:'c'},content:[file,text]}}})
const checkpoint = event(5,{type:'user/message',data:{...userFields,content:[text],source:{kind:'compact-checkpoint'}}})
const summary = event(6,{type:'compaction/summary',data:{text:'summary'}})
const records = [header,title,user,assistant,tool,result,checkpoint,summary]
const log = Buffer.from(records.join(''))

function scan(data: Buffer, block: number) {
  const scanner = new LogScanner('sid',format)
  for (let pos=0;pos<data.length;pos+=block) scanner.push(data.subarray(pos,pos+block))
  return scanner.finish()
}

test('counts UTF-8, escapes, nested content and envelopes once even at byte boundaries', () => {
  for (const block of [1,2,7,17,log.length]) {
    const stats = scan(log,block)
    assert.equal(stats.events,records.length-1)
    assert.equal(stats.logical,log.length)
    assert.equal(stats.title,'标题 "A" 🌸')
    assert.deepEqual(stats.counts,{
      prompt:Buffer.byteLength(user)-bytes(image),
      assistant:Buffer.byteLength(assistant)-bytes(call)-bytes(reasoning)-bytes(stream),
      reasoning:bytes(reasoning), calls:bytes(call)+Buffer.byteLength(tool),
      results:Buffer.byteLength(result)-bytes(file), streams:bytes(stream),
      media:bytes(image)+bytes(file), context:0, compaction:Buffer.byteLength(checkpoint+summary), catalog:0, memory:0,
      other:Buffer.byteLength(header+title),
    })
    assert.equal(Object.values(stats.counts).reduce((a,b)=>a+b),log.length)
  }
  const escaped = Buffer.from(header+'{"type":"user\\u002fmessage","surfaceOp":"append","seq":0,"time":0,"data":{"role":"user","id":"u","source":{"kind":"runtime-context"},"content":[]}}\r\n')
  assert.equal(scan(escaped,1).counts.context,escaped.length-Buffer.byteLength(header))
})

test('PTC separates repeated arguments from outcomes and reads only host attachment slots',()=>{
  const content = [image,file]
  const message = {content,source:{kind:'user'}}
  for (const args of [{content},true,'scalar',null,[message]]) {
    const start = event(0,{data:{arguments:args},type:'tool/ptc-dispatch-start'})
    const settled = event(1,{data:{content:[...content,text],message,arguments:args,meta:message},type:'tool/ptc-dispatch'})
    const team = event(2,{data:{message,content},type:'team/message/queued'})
    const inbox = event(3,{data:{inserted:[message,message],message},type:'agent/inbox/spliced'})
    const compact = event(4,{data:{rawOutput:content,summary:content,content},type:'compaction/summary'})
    const opaque = event(5,{data:{message,content,inserted:[message],summary:content},type:'plugin:note/content',ignorable:true})
    const raw = Buffer.from(header+start+settled+team+inbox+compact+opaque)
    const media = bytes(image)+bytes(file)
    for (const width of [1,31,raw.length]) {
      const {counts} = scan(raw,width)
      assert.equal(counts.calls,Buffer.byteLength(start)+bytes(args))
      assert.equal(counts.results,Buffer.byteLength(settled)-bytes(args)-media)
      assert.equal(counts.media,6*media)
      assert.equal(counts.compaction,Buffer.byteLength(compact)-2*media)
      assert.equal(Object.values(counts).reduce((a,b)=>a+b),raw.length)
    }
  }
})

test('rejects unrelated, incomplete, malformed or too deeply nested logs', () => {
  for (const raw of ['',header+header,header.replace('sid','bad'),header+title.slice(0,-1), header+'[]\n',
    header+'{"type":"foo","data":[true,]}\n',header+'{"type":"foo","data":"\\q"}\n',
    header+'{"type":"foo","data":'+ '['.repeat(300)+'1'+']'.repeat(300)+'}\n']) {
    assert.throws(()=>scan(Buffer.from(raw),1),InvalidLog)
  }
  assert.throws(()=>scan(Buffer.concat([log,Buffer.of(255)]),2),InvalidLog)
})

test('reads plaintext and concatenated zstd frames identically, leaves source files intact',async t=>{
  const dir = await mkdtemp(join(tmpdir(),'ov-logs-'))
  t.after(()=>rm(dir,{recursive:true,force:true}))
  const zstd = Buffer.concat(records.map(row=>zstdCompressSync(row)))
  for (const [name,data] of [['plain.jsonl',log],['frames.jsonl.zstd',zstd]] as const) {
    const path = join(dir,name)
    await writeFile(path,data)
    const input = {path,id:'sid',size:data.length}
    const progress: number[] = []
    assert.deepEqual(await analyzeFile(input,n=>progress.push(n)),{result:scan(log,1)})
    assert.ok(progress.length && progress.every(n=>n>0 && n<=input.size))
    assert.deepEqual(await readFile(path),data)
    assert.deepEqual(await analyzeFile({...input,size:1},()=>{}),{issue:'changed'})
    await writeFile(path,data.subarray(0,-3))
    assert.deepEqual(await analyzeFile({...input,size:input.size-3},()=>{}),{issue:'invalid'})
    await writeFile(path,data)
    const changed = await analyzeFile(input,()=>appendFileSync(path,'x'))
    assert.deepEqual(changed,{issue:'changed'})
    assert.deepEqual(await analyzeFile(input,()=>{}),{issue:'changed'})
  }
})

test('listing isolates corrupt headers and uses only bounded reads in the mounted store',async t=>{
  const root = await mkdtemp(join(tmpdir(),'ov-inventory-'))
  t.after(()=>rm(root,{recursive:true,force:true}))
  const identity = JSON.stringify(['jsonl',root])
  assert.equal(jsonlRoot(identity),root)
  for (const other of ['not-json','["db","/data"]','["jsonl","relative"]','["jsonl","/x",true]'])
    assert.equal(jsonlRoot(other),undefined)
  const headerFor = (id:string) => line({...metadata,id})
  async function add(id:string, data:string|Buffer,version=SESSION_FORMAT_VERSION) {
    const dir = join(root,'_no-cwd',id)
    await mkdir(dir,{recursive:true})
    const file = join(dir,'session.v'+version+'.jsonl'+(typeof data==='string'?'':'.zstd'))
    await writeFile(file,data)
    return file
  }
  const path = await add('sid',Buffer.concat([await promisify(zstdCompress)(headerFor('sid'),{params:{[constants.ZSTD_c_checksumFlag]:1}}),zstdCompressSync(title)]))
  await add('plain',headerFor('plain')+title)
  await add('mismatch',zstdCompressSync(headerFor('other')))
  await add('invalid',Buffer.from([0x28,0xb5]))
  await add('giant',zstdCompressSync(' '.repeat(300_000)+headerFor('giant')))
  await add('merged',zstdCompressSync(headerFor('merged')+title))
  await add('old',zstdCompressSync(headerFor('old')),SESSION_FORMAT_VERSION-1)
  await add('future',zstdCompressSync(headerFor('future')),SESSION_FORMAT_VERSION+1)
  const forbidden = ()=>assert.fail('Must not open a session or use unbounded header readers')
  const ctx = {
    workspaceRegistry:{archivedSessionIds:['sid'],resolveBySession:()=>({title:'Project'})},
    get:(name:string)=>name==='sessions'?{list:()=>[{header:{id:'live',createdAt:9}}]}:undefined,
    sessionPersistence:{persistenceId:identity,config:{root},list:forbidden,stat:forbidden,open:forbidden},
  }
  const service = new AnalysisService(ctx as unknown as ConstructorParameters<typeof AnalysisService>[0])
  t.after(()=>service.dispose())
  const data = await service.request('list',undefined)
  assert.ok('rows' in data)
  assert.equal(JSON.stringify(data).includes(root),false)
  const row = (id:string)=>data.rows.find(r=>r.id===id)!
  assert.ok(row('sid').archived && !row('sid').unavailable)
  assert.equal(row('sid').project,'Project')
  assert.equal(row('plain').unavailable,'encoding')
  assert.equal(row('live').unavailable,'unwritten')
  for (const id of ['mismatch','invalid','giant','merged']) assert.equal(row(id).unavailable,'invalid',id)
  assert.equal(row('old').unavailable,'migration')
  assert.equal(row('future').unavailable,'unsupported')
  assert.deepEqual(await service.request('start',path),{issue:'changed'})
  assert.deepEqual(await service.request('delete',row('sid').key),{issue:'cancelled'})
  const source = (await inventory(root)).items.get('sid')!.source!
  await writeFile(path,Buffer.alloc(source.size))
  assert.deepEqual(await analyzeFile(source,()=>{}),{issue:'changed'})
})

test('a partial next frame or checksum is never reported as a successful scan',async t=>{
  const dir = await mkdtemp(join(tmpdir(),'ov-framing-'))
  t.after(()=>rm(dir,{recursive:true,force:true}))
  const path = join(dir,'sample.jsonl.zstd')
  const first = zstdCompressSync(header)
  const second = zstdCompressSync(title,{params:{[constants.ZSTD_c_checksumFlag]:1}})
  const frames = new ZstdFrames()
  for (const byte of Buffer.concat([first,second])) frames.push(Buffer.from([byte]))
  frames.finish()
  for (let i=1;i<second.length;i++) {
    const bytes = Buffer.concat([first,second.subarray(0,i)])
    await writeFile(path,bytes)
    assert.deepEqual(await analyzeFile({path,id:'sid',size:bytes.length},()=>{}),{issue:'invalid'},'cut at '+i)
  }
  const corrupt = Buffer.concat([first,second])
  corrupt[corrupt.length-1] = corrupt.at(-1)! ^ 1
  await writeFile(path,corrupt)
  assert.deepEqual(await analyzeFile({path,id:'sid',size:corrupt.length},()=>{}),{issue:'invalid'})
})

test('only actual prompts count as user input and injected sources stay separate',()=>{
  const groups = {
    prompt:['user'], catalog:['skill-catalog'], compaction:['compact-checkpoint'],
    memory:['vulcan-memory','vulcan-sqlite-memory'],
    context:['agent-instructions','runtime-context','time-context','new-producer'],
  } as const
  const tools = [{name:'inspect',inputSchema:{content:[image]}}]
  const request = event(1,{type:'request/header',data:{header:{config:{provider:'p',model:'m'},tools}}})
  for (const [group,kinds] of Object.entries(groups)) for (const kind of kinds) {
    const msg = event(0,{data:{...userFields,content:[text],source:{extra:{kind:'user'},kind}},type:'user/message'})
    const data = Buffer.from(header+msg+request)
    const {counts} = scan(data,1)
    assert.equal(counts.prompt,kind==='user'?Buffer.byteLength(msg):0,kind)
    assert.equal(counts.catalog,bytes(tools)+(group==='catalog'?Buffer.byteLength(msg):0),kind)
    assert.equal(counts.context,Buffer.byteLength(request)-bytes(tools)+(group==='context'?Buffer.byteLength(msg):0),kind)
    assert.equal(counts.compaction,group==='compaction'?Buffer.byteLength(msg):0,kind)
    assert.equal(counts.memory,group==='memory'?Buffer.byteLength(msg):0,kind)
    assert.equal(Object.values(counts).reduce((a,b)=>a+b),data.length)
  }
})

test('validates native physical headers, event envelopes, messages and seed markers',()=>{
  const badHeaders = [
    {delegationDepth:undefined},{delegationDepth:-1},{delegationDepth:0.1},{origin:'extra'},
    {cwd:'relative'},{parentSession:null},{agentPreset:2},{version:format.version+1},
    {isSeeded:1},{createdAt:-1},{approvalPolicy:'removed'},{isSeeded:true},
  ]
  for (const fields of badHeaders)
    assert.throws(()=>scan(Buffer.from(line({...metadata,...fields})),2),InvalidLog,JSON.stringify(fields))
  for (const origin of ['side','subagent','rewind'])
    assert.equal(scan(Buffer.from(line({...metadata,origin,parentSession:'root'})),1).events,0)
  const marker = event(0,{type:'session/end-seed',data:{inherited:true}})
  assert.equal(scan(Buffer.from(line({...metadata,isSeeded:true})+marker),5).events,1)
  const base = {type:'session/title',seq:0,time:1,data:{title:'ok'}}
  for (const override of [
    {seq:undefined},{time:undefined},{data:undefined},{type:undefined},{seq:1},{seq:'0'},{seq:null},
    {time:1.5},{time:false},{time:'1'},{time:Number.MAX_SAFE_INTEGER+1},{ignorable:false},
    {unknown:true},{type:'unknown'},{type:'user/message',data:{source:{kind:'user'}}},
    {type:'tool/result',data:{message:{content:[]}}},{type:'assistant/message',data:{}},
  ]) assert.throws(()=>scan(Buffer.from(header+line({...base,...override})),1),InvalidLog,JSON.stringify(override))
  assert.throws(()=>scan(Buffer.from(header+marker),1),InvalidLog)
  assert.equal(scan(Buffer.from(header+line({...base,type:'unknown',ignorable:true})),1).events,1)
})

test('native V4 structure checks are order-independent and leave extension fields opaque',()=>{
  const user = {...userFields,content:[text],source:{kind:'user'}}
  const tool = {id:'t',role:'tool',source:{kind:'tool',callId:'c'},toolCallId:'c',content:[text]}
  const developer = {id:'d',role:'developer',source:{kind:'tool-registry'},content:[]}
  const retired = {type:'tool-result',content:[]}
  const config = {provider:'p',model:'m'}
  const check = (type:string,data:unknown,width:number) => scan(Buffer.from(header+event(0,{data,type})),width)
  const invalid: [string,unknown][] = [
    ['request/header',null],['request/header',{header:[]}],['request/header',{header:{config,system:null}}],
    ['user/message',{...user,source:{kind:'plugin'}}],['user/message',{...user,content:[retired]}],
    ['tool/result',{message:{...tool,isError:'false'}}],['tool/result',{message:{...tool,isError:null}}],
    ['tool/result',{message:{...tool,isError:false},error:{}}],['tool/result',{message:{...tool,content:[retired]}}],
    ['developer/message',{message:developer}],['developer/message',{turn:1,step:0,message:developer}],
    ['developer/message',{turn:'1',step:1,message:developer}],
    ['tool/ptc-dispatch',{content:[retired]}],['team/message/queued',{message:{content:[retired]}}],
    ['agent/inbox/spliced',{inserted:[user,{source:{kind:'plugin'}},user]}],
    ['session/title-llm-request',{messages:[{...user,content:[retired]}]}],
    ['compaction/summary',{rawOutput:[retired]}],
    ['assistant/attempt',{stream:[{chunk:{block:retired,type:'block-end'},type:'chunk'}]}],
  ]
  for (const width of [1,17,65536]) {
    for (const [type,data] of invalid) assert.throws(()=>check(type,data,width),InvalidLog,type)
    assert.equal(check('developer/message',{turn:1,step:1,message:developer},width).events,1)
    assert.equal(check('tool/result',{message:{...tool,isError:true},error:{}},width).events,1)
    assert.equal(check('tool/result',{message:{...tool,isError:false}},width).events,1)
    assert.equal(check('request/header',{header:{config,tools:[{system:true,content:[retired]}]}},width).events,1)
    const extra = {source:{kind:'plugin'},content:[retired],header:{system:true},inserted:[null]}
    assert.equal(scan(Buffer.from(header+event(0,{data:extra,type:'plugin:extension',ignorable:true})),width).events,1)
  }
})

test('surface operations and citations are validated only on eligible events, independent of field order',()=>{
  const data = {...userFields,source:{kind:'user'},content:[text]}
  const prefix = header+event(0,{type:'user/message',data})
  const replace = {op:'replace',endSeq:0,startSeq:0}
  const input = (fields:object)=>Buffer.from(prefix+line({data,seq:1,time:2,type:'user/message',...fields}))
  for (const width of [1,31,65536]) {
    for (const surfaceOp of [undefined,null,false,[],{},'invalid',{...replace,op:'append'},
      {...replace,extra:true},{...replace,startSeq:'0'},{...replace,startSeq:-1},{...replace,endSeq:1}])
      assert.throws(()=>scan(input({surfaceOp,sourceEventSeqs:[0]}),width),InvalidLog)
    for (const fields of [
      {surfaceOp:'append',sourceEventSeqs:[]},{surfaceOp:replace},
      {type:'session/title',surfaceOp:'append'},{type:'session/title',sourceEventSeqs:[0]},
      {...JSON.parse(assistant),seq:1,sourceEventSeqs:[0]},
    ]) assert.throws(()=>scan(input(fields),width),InvalidLog)
    const replaced = line({seq:1,time:2,sourceEventSeqs:[0],surfaceOp:replace,data,type:'user/message'})
    assert.equal(scan(Buffer.from(prefix+replaced),width).events,2)
    assert.equal(scan(input({type:'plugin:extra',ignorable:true,surfaceOp:{custom:true},sourceEventSeqs:[]}),width).events,2)
  }
})

test('system blocks validate typed fields and attachments without interpreting unrelated payloads',()=>{
  const attachment = {attachmentId:'photo',mediaType:'image/png',bytes:10,width:4,height:3}
  const photo = {type:'image',attachment}
  const run = (content:unknown[],width:number)=>scan(Buffer.from(header+event(0,{type:'system/message',
    data:{turn:1,step:1,message:{id:'s',role:'system',content,source:{kind:'system-prompt'}}}})),width)
  for (const width of [1,13,65536]) {
    for (const block of [null,[],{},false,{type:'text',text:{}},{type:'reasoning'},call,image,
      ...[{attachmentId:''},{mediaType:'invalid'},{width:0},{height:1.1},{bytes:-1},{name:null},
        {originalDimensions:{width:1}},{originalDimensions:[]}]
        .map(fields=>({type:'image',attachment:{...attachment,...fields}}))])
      assert.throws(()=>run([text,block],width),InvalidLog)
    const extra = {type:'plugin:custom',attachment:{bytes:-1}}
    const original = {...attachment,originalDimensions:{width:9,height:8}}
    const second = {attachment:original,type:'image'}
    const stats = run([photo,second,text,reasoning,{...call,id:'c',name:'inspect'},extra],width)
    assert.equal(stats.counts.media,bytes(photo)+bytes(second))
  }
})

test('V4 tool changes belong to developer messages and deferLoading is a true-only marker',()=>{
  const add = {toolName:'inspect',type:'tool-addition'}
  const remove = {type:'tool-removal',toolName:'inspect'}
  const definition = {name:'inspect',description:'example',parameters:{},deferLoading:true}
  const request = (fields:object)=>event(0,{type:'request/header',data:{header:{config:{},...fields}}})
  const prefix = header+request({tools:[definition],adapterDefaults:{maxTokens:true}})
  const dev = (content:object[],headerSeq?:unknown)=>event(1,{type:'developer/message',data:{
    headerSeq,turn:1,step:1,message:{content,role:'developer',id:'d',source:{kind:'tool-registry'}},
  }})
  for (const width of [1,17,65536]) {
    for (const fields of [{tools:[]},{adapterDefaults:{}},...['true',null,1,false,{}].map(deferLoading=>
      ({tools:[definition,{...definition,deferLoading}]}))])
      assert.throws(()=>scan(Buffer.from(header+request(fields)),width),InvalidLog)
    for (const row of [dev([add]),dev([add],1),dev([add],'0'),dev([remove],0),
      dev([{...add,tool:{}}],0),dev([{...remove,toolName:''}]),dev([{...add,toolName:''}],0),
      event(1,{type:'user/message',data:{...userFields,source:{kind:'user'},content:[add]}}),
      event(1,{type:'compaction/summary',data:{summary:[remove]}}),
      event(1,{type:'assistant/attempt',data:{stream:[{type:'chunk',chunk:{type:'block-end',block:add}}]}})])
      assert.throws(()=>scan(Buffer.from(prefix+row),width),InvalidLog)
    for (const row of [dev([text,remove,add],0),dev([remove]),dev([])])
      assert.equal(scan(Buffer.from(prefix+row),width).events,2)
  }
})

test('physical source ranges are checked without expanding them, even before the event type',()=>{
  const prefix = header+title+user+assistant+tool
  const row = (sourceEventSeqs:unknown)=>Buffer.from(prefix+event(4,{
    sourceEventSeqs,type:'user/message',surfaceOp:'append',
    data:{...userFields,content:[text],source:{kind:'user'}},
  }))
  for (const refs of [[3,1,0],[[0,2],3],[0,[1,3]],[[0,0],[1,3]]])
    assert.equal(scan(row(refs),1).events,5)
  for (const refs of [false,{},[null],['1'],[true],[-1],[1.5],[4],[{},1],[2,1,2],[[1]],
    [[1,2,3]],[[[0],1]],[[]],[[2,1]],[[1,4]],[[0,Number.MAX_SAFE_INTEGER]],
    [[0,2],2],[1,0,[2,3]],[[0,1],3,2],[[0,1],[1,2]]])
    assert.throws(()=>scan(row(refs),3),InvalidLog,JSON.stringify(refs))
  for (const data of [null,[],true,'ignored'])
    assert.throws(()=>scan(Buffer.from(header+event(0,{data,type:'session/end-seed'})),1),InvalidLog)
})

test('long identifiers preserve presence and tool pair equality across escaped UTF-8 boundaries',()=>{
  const long = 'x'.repeat(1021)+'🌸'.repeat(1024)
  const msg = (id:string)=>event(0,{type:'user/message',data:{id,role:'user',content:[],source:{kind:'user'}}})
  for (const id of ['z'.repeat(1023),'z'.repeat(1024),long])
    assert.equal(scan(Buffer.from(header+msg(id)),1).counts.prompt,Buffer.byteLength(msg(id)))
  const pair = (callId:string,toolCallId:string)=>Buffer.from(header+event(0,{
    type:'tool/result',data:{message:{id:long,role:'tool',content:[],source:{kind:'tool',callId},toolCallId}},
  }).replace(callId,callId.replaceAll('🌸','\\ud83c\\udf38')))
  for (const width of [1,17,1024,65536]) {
    assert.equal(scan(pair(long,long),width).events,1)
    assert.throws(()=>scan(pair(long,long+'x'),width),InvalidLog)
    assert.equal(scan(pair('🌸'.repeat(100),'🌸'.repeat(100)),width).events,1)
  }
})

test('plugin payloads and out-of-envelope content never contribute message blocks',()=>{
  const content = [image,file,reasoning,call]
  const extension = event(0,{data:{content,message:{content},stream,header:{tools:content}},
    ignorable:true,type:'plugin:note/content'})
  const nested = event(1,{data:{message:{content},source:{kind:'user'},content:[text],...userFields},type:'user/message'})
  const data = Buffer.from(header+extension+nested)
  const {counts} = scan(data,1)
  assert.equal(counts.other,Buffer.byteLength(header+extension))
  assert.equal(counts.prompt,Buffer.byteLength(nested))
  for (const k of ['media','reasoning','calls','streams','catalog'] as const) assert.equal(counts[k],0)
})

async function listingFixture(t: TestContext, count: number) {
  const root = await mkdtemp(join(tmpdir(),'ov-list-'))
  const service = new AnalysisService({
    workspaceRegistry:{archivedSessionIds:[],resolveBySession:()=>undefined},
    get:()=>undefined,sessionPersistence:{persistenceId:JSON.stringify(['jsonl',root]),config:{root,compression:'none'}},
  } as unknown as ConstructorParameters<typeof AnalysisService>[0])
  t.after(async()=>{
    service.dispose()
    t.mock.restoreAll()
    syncBuiltinESMExports()
    await rm(root,{recursive:true,force:true})
  })
  for (let index=0;index<count;index++) {
    const id = 'row-'+index
    const dir = join(root,'_no-cwd',id)
    await mkdir(dir,{recursive:true})
    await writeFile(join(dir,'session.v'+format.version+'.jsonl'),line({...metadata,id})+title)
  }
  return {service,root}
}

test('generation selection ignores unsafe numbers and isolates mixed compression in either order',async t=>{
  const {root} = await listingFixture(t,3)
  const folder = (i:number)=>join(root,'_no-cwd','row-'+i)
  const current = 'session.v'+format.version+'.jsonl'
  await writeFile(join(folder(0),'session.v9007199254740992.jsonl.zstd'),'')
  await writeFile(join(folder(1),'session.v1.jsonl.zstd'),'')
  await writeFile(join(folder(2),current+'.zstd'),zstdCompressSync(line({...metadata,id:'row-2'})))
  await fs.rename(join(folder(2),current),join(folder(2),'session.v1.jsonl'))
  const {items} = await inventory(root)
  assert.equal(items.get('row-0')?.source?.path,join(folder(0),current))
  for (const id of ['row-1','row-2']) assert.equal(items.get(id)?.unavailable,'invalid')
})

test('old generations add disk bytes only and never enter scan progress or cache identity',async t=>{
  const {root,service} = await listingFixture(t,1)
  const dir = join(root,'_no-cwd','row-0')
  const latest = await fs.stat(join(dir,'session.v'+format.version+'.jsonl'))
  const list = async()=>{
    const result = await service.request('list',undefined)
    assert.ok('rows' in result)
    return result.rows.find(row=>row.id==='row-0')!
  }
  const initial = await list()
  const old = join(dir,'session.v'+(format.version-1)+'.jsonl')
  await writeFile(old,'x'.repeat(2048))
  await writeFile(join(dir,'session.jsonl'),'old')
  const row = await list()
  assert.equal(row.key,initial.key)
  assert.equal(row.currentDisk,latest.size)
  assert.equal(row.disk,latest.size+2051)
  const source = (await inventory(root)).items.get(row.id)!.source!
  assert.equal(source.size,latest.size)
  const outcome = await analyzeFile(source,n=>assert.ok(n<=latest.size))
  assert.ok('result' in outcome && outcome.result.logical===latest.size)
  assert.deepEqual(diskTotals([row],0),{current:latest.size,history:2051,total:row.disk,incomplete:false})
  assert.ok(diskTotals([row],1).incomplete)
  const stat = fs.lstat
  t.mock.method(fs,'lstat',(path:string,opts:any)=>path===old
    ? Promise.reject(Object.assign(new Error(),{code:'EACCES'})) : stat(path,opts))
  syncBuiltinESMExports()
  const partial = await list()
  assert.equal(partial.unavailable,undefined)
  assert.equal(partial.key,initial.key)
  assert.equal(partial.partialDisk,true)
  assert.equal(partial.disk,latest.size+3)
  assert.deepEqual(diskTotals([partial],0),{current:latest.size,history:3,total:latest.size+3,incomplete:true})
  await writeFile(join(dir,'session.v1.jsonl'),'x'.repeat(1024*1024))
  assert.equal(diskTotals([await list()],0).history,1024*1024+3)
})

test('a valid append between enumeration and opening the header is retryable',async t=>{
  const {root,service} = await listingFixture(t,1)
  const path = join(root,'_no-cwd','row-0','session.v'+format.version+'.jsonl')
  const open = fs.open
  let appended = false
  t.mock.method(fs,'open',(...args:Parameters<typeof open>)=>{
    if (!appended && args[0]===path) {
      appendFileSync(path,event(1,{type:'session/title',data:{title:'Updated',source:{kind:'user'},messageSeqs:[]}}))
      appended = true
    }
    return open(...args)
  })
  syncBuiltinESMExports()
  const first = await service.request('list',undefined)
  assert.ok('rows' in first && appended)
  assert.equal(first.rows.find(row=>row.id==='row-0')?.unavailable,'changed')
  const source = (await inventory(root)).items.get('row-0')!.source!
  const retried = await analyzeFile(source,()=>{})
  assert.ok('result' in retried && retried.result.events===2)
})

test('alternate no-cwd project casing requires the same physical directory',async t=>{
  const {root} = await listingFixture(t,0)
  const directory = join(root,'_NO-CWD','sid')
  await mkdir(directory,{recursive:true})
  const name = 'session.v'+format.version+'.jsonl'
  const file = join(directory,name)
  await writeFile(file,header)
  const same = await fs.realpath(join(root,'_no-cwd','sid',name)).catch(()=>undefined)===await fs.realpath(file)
  const {items} = await inventory(root)
  assert.equal(items.has('sid'),same)
  if (same) assert.equal(items.get('sid')?.source?.id,'sid')
})

test('one vanished or inaccessible project does not discard readable sessions',async t=>{
  const {service,root} = await listingFixture(t,2)
  const gone = join(root,'--gone--')
  const denied = join(root,'--denied--')
  await mkdir(gone)
  await mkdir(denied)
  const read = fs.readdir
  t.mock.method(fs,'readdir',async (path:string,options:any)=>{
    if (path===denied) throw Object.assign(new Error('denied'),{code:'EACCES'})
    const entries = await read(path,options)
    if (path===root) await fs.rmdir(gone)
    return entries
  })
  syncBuiltinESMExports()
  const data = await service.request('list',undefined)
  assert.ok('rows' in data)
  assert.equal(data.rows.length,2)
  assert.equal(data.skippedProjects,1)
  assert.ok(data.rows.every(row=>!row.unavailable))
  assert.ok(!JSON.stringify(data).includes('denied'))
})

test('JSONL encoding follows the mounted store even for a lone opposite generation',async t=>{
  const {root,service} = await listingFixture(t,1)
  const base = join(root,'_no-cwd','row-0','session.v'+format.version+'.jsonl')
  const data = await readFile(base)
  await fs.unlink(base)
  const split = data.indexOf(10)+1
  const compressed = Buffer.concat([zstdCompressSync(data.subarray(0,split)),zstdCompressSync(data.subarray(split))])
  await writeFile(base+'.zstd',compressed)
  const result = await service.request('list',undefined)
  assert.ok('rows' in result)
  const row = result.rows.find(row=>row.id==='row-0')!
  assert.equal(row.unavailable,'encoding')
  assert.equal(row.disk,compressed.length)
  assert.equal((await inventory(root,undefined,'none')).items.get(row.id)?.source,undefined)
  assert.ok((await inventory(root,undefined,'zstd')).items.get(row.id)?.source)
})

test('alternate session casing respects the filesystem and keeps the header id through analysis',async t=>{
  const {root} = await listingFixture(t,0)
  const name = 'session.v'+format.version+'.jsonl'
  for (const [folder,canonical,id] of [['Test','test','test'],['test~003a','test~003A','test:']] as const) {
    const dir = join(root,'_no-cwd',folder)
    await mkdir(dir,{recursive:true})
    const file = join(dir,name)
    await writeFile(file,line({...metadata,id}))
    const same = await fs.realpath(join(root,'_no-cwd',canonical,name)).catch(()=>undefined)===await fs.realpath(file)
    const {items} = await inventory(root)
    if (same) {
      const row = items.get(id)!
      assert.equal(row.source?.id,id)
      assert.equal(items.has(folder),false)
      assert.ok('result' in await analyzeFile(row.source!,()=>{}))
    } else assert.equal(items.get(folder)?.unavailable,'invalid')
  }
})

test('alternate project casing is valid only on a filesystem resolving it to the same log',async t=>{
  const {root} = await listingFixture(t,0)
  const cwd = join(parse(root).root,'Example')
  const key = '--'+cwd.replace(/[\\/:]+/g,'-').replace(/^-+/,'')+'--'
  const filename = 'session.v'+format.version+'.jsonl'
  const folder = join(root,key.toLowerCase(),'sid')
  await mkdir(folder,{recursive:true})
  const file = join(folder,filename)
  await writeFile(file,line({...metadata,cwd}))
  const expected = join(root,key,'sid',filename)
  const same = await fs.realpath(expected).catch(()=>undefined)===await fs.realpath(file)
  assert.equal((await inventory(root)).items.get('sid')?.unavailable,same?undefined:'invalid')
  await writeFile(file,line({...metadata,cwd:join(cwd,'other')}))
  assert.equal((await inventory(root)).items.get('sid')?.unavailable,'invalid')
})

test('a disconnect during start or polling releases the slot without cancelling a later owner',async t=>{
  const {service} = await listingFixture(t,1)
  const listing = await service.request('list',undefined)
  assert.ok('rows' in listing)
  const key = listing.rows[0]!.key
  const start = async (signal?:AbortSignal)=>{
    const reply = await service.request('start',key,signal)
    assert.ok('ticket' in reply)
    return reply.ticket
  }
  const disconnected = new AbortController()
  const abandoned = await start(disconnected.signal)
  disconnected.abort()
  assert.deepEqual(await service.request('start',key,disconnected.signal),{issue:'cancelled'})
  assert.deepEqual(await service.request('poll',abandoned),{issue:'cancelled'})
  const first = new AbortController()
  const ticket = await start(first.signal)
  const polling = new AbortController()
  const result = service.request('poll',ticket,polling.signal)
  first.abort()
  assert.deepEqual(await service.request('start',key),{issue:'busy'})
  polling.abort()
  const next = await start()
  assert.deepEqual(await result,{issue:'cancelled'})
  await service.request('cancel',ticket)
  assert.deepEqual(await service.request('start',key),{issue:'busy'})
  await service.request('cancel',next)
})

test('disposing during the first header stops outstanding enumeration',async t=>{
  const {service} = await listingFixture(t,64)
  const open = fs.open
  let opened = 0
  t.mock.method(fs,'open',(...args:Parameters<typeof open>)=>{
    if (++opened===1) service.dispose()
    return open(...args)
  })
  syncBuiltinESMExports()
  assert.deepEqual(await service.request('list',undefined),{issue:'cancelled'})
  assert.equal(opened,1)
})

test('one reader can leave a shared listing, and abandoning the last reader stops work',async t=>{
  const {service} = await listingFixture(t,8)
  const first = new AbortController()
  const left = service.request('list',undefined,first.signal)
  const remaining = service.request('list',undefined)
  first.abort()
  assert.deepEqual(await left,{issue:'cancelled'})
  const data = await remaining
  assert.ok('rows' in data && data.rows.length===8)
  const last = new AbortController()
  const abandoned = service.request('list',undefined,last.signal)
  last.abort()
  assert.deepEqual(await abandoned,{issue:'cancelled'})
  const retry = await service.request('list',undefined)
  assert.ok('rows' in retry && retry.rows.length===8)
})
