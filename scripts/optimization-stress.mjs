import assert from 'node:assert/strict'
import { createWriteStream } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { pipeline } from 'node:stream/promises'
import { constants, createZstdCompress, zstdCompressSync } from 'node:zlib'
import { SESSION_FORMAT_VERSION as version } from '@deepseek-ai/dsh-session'
import { validateStoredEvents } from '@deepseek-ai/dsh-session-persistence'
import { apply } from '../packages/openvulcan/lib/optimization.js'
import { historySample } from './history-check.mjs'

const root = await mkdtemp(path.join(tmpdir(),'ov-analysis-'))
const mib = 1024 * 1024
const header = id => JSON.stringify({type:'session',id,version,createdAt:1,isSeeded:false,delegationDepth:0})+'\n'
// Keep the session lifecycle intact. Only the text of one tool result grows.
// 保留完整的回合、步骤和工具调用顺序，只有工具返回的正文按块扩展。
const call = {type:'tool-call',id:'c',name:'inspect',arguments:'{}'}
const step = {turn:1,step:1}
const rows = [
  {type:'turn/start',data:{turn:1}},
  {type:'step/start',data:step},
  {type:'assistant/message',surfaceOp:'append',data:{...step,stream:[],message:{
    id:'answer',role:'assistant',source:{kind:'model',provider:'p',model:'m'},content:[call]}}},
  {type:'tool/call',data:{...step,callId:call.id,name:call.name,arguments:call.arguments}},
  {type:'tool/result',surfaceOp:'append',data:{...step,message:{id:'t',role:'tool',
    source:{kind:'tool',callId:call.id},toolCallId:call.id,content:[{type:'text',text:'__payload__'}]}}},
  {type:'step/end',data:step},
  {type:'turn/end',data:{turn:1,reason:{kind:'completed'}}},
].map((event,seq)=>({...event,seq,time:seq+1}))
validateStoredEvents(JSON.parse(header('stress')),rows)
const [start,end] = rows.map(row=>JSON.stringify(row)+'\n').join('').split('__payload__')
const resultBytes = Buffer.byteLength(JSON.stringify(rows.find(row=>row.type==='tool/result'))+'\n')-'__payload__'.length
const payload = 1024 * mib
async function add(id,tail = Buffer.alloc(0),base=root) {
  const dir = path.join(base,'_no-cwd',id)
  await mkdir(dir,{recursive:true})
  const file = path.join(dir,'session.v'+version+'.jsonl.zstd')
  await writeFile(file,Buffer.concat([zstdCompressSync(header(id)),tail]))
  return file
}

// Exercise the packed API and its real worker without any unbounded host reader.
// 走打包后的接口和真实工作线程，禁止回退到宿主整帧读取。
const cleanup = []
let route
const forbidden = ()=>assert.fail('Unbounded DSH reader used')
async function request(action,key,signal) {
  const response = await route.fetch(new Request('http://localhost'+route.path,{
    method:'POST',signal,headers:{'X-OpenVulcan':'1'},body:JSON.stringify({action,key}),
  }))
  assert.equal(response.status,200)
  return response.json()
}
async function batch(keys,rowSize,started) {
  const {ticket} = started ?? await request('start',keys)
  assert.ok(ticket)
  const outcomes = new Map()
  let polls = 0
  const decoded = []
  for (;;) {
    const reply = await request('poll',ticket)
    polls++
    assert.ok(!reply.issue,reply.issue)
    if (reply.progress?.logical > 0 && reply.progress.bytes===rowSize) decoded.push(reply.progress.logical)
    for (const {key,outcome} of reply.updates) {
      assert.equal(outcomes.has(key),false)
      outcomes.set(key,outcome)
    }
    if (reply.done) break
  }
  assert.deepEqual([...outcomes.keys()],keys)
  return {outcomes,polls,decoded}
}

try {
  apply({
    inject(){},on(){},effect(fn){cleanup.push(fn())},
    connection:{fetch:{register(r){route=r}}},
    sessionPersistence:{persistenceId:JSON.stringify(['jsonl',root]),config:{root,compression:'zstd'},list:forbidden,stat:forbidden,open:forbidden},
    workspaceRegistry:{archivedSessionIds:[],resolveBySession(){}},get(){},
  })
  // Generate both a valid huge event and a malformed merged header frame.
  // 两种样本均不拼接长字符串，覆盖列表和扫描阶段的内存边界。
  async function* chunks(merged) {
    if (merged) yield header('merged')
    yield start
    const block = Buffer.alloc(64 * 1024,65)
    for (let bytes=0;bytes<payload;bytes+=block.length) yield block
    yield end
  }
  const file = await add('stress')
  await pipeline(chunks(false),createZstdCompress(),createWriteStream(file,{flags:'a'}))
  await pipeline(chunks(true),createZstdCompress({params:{[constants.ZSTD_c_windowLog]:18}}),
    createWriteStream(await add('merged')))
  const changed = await add('changed')
  await add('partial',Buffer.from([0x28,0xb5,0x2f]))
  const small = Array.from({length:128},(_,i)=>'small-'+i)
  for (const id of small) await add(id,zstdCompressSync(start+'ok'+end))

  const baseline = process.memoryUsage().rss
  const listing = (await request('list')).rows
  const row = id=>listing.find(r=>r.id===id)
  const key = id=>row(id).key
  assert.equal(row('merged').unavailable,'invalid')
  assert.equal(row('stress').disk,(await stat(file)).size)
  await writeFile(changed,'broken')
  const began = Date.now()
  const {outcomes,polls,decoded} = await batch(['changed','partial','stress',small[0]].map(key),row('stress').disk)
  assert.ok(decoded.length>1 && decoded.at(-1)>decoded[0], 'No decoder progress after the final compressed read')
  const outcome = outcomes.get(key('stress'))
  assert.deepEqual(outcomes.get(key('changed')),{issue:'changed'})
  assert.deepEqual(outcomes.get(key('partial')),{issue:'invalid'})
  assert.ok(outcomes.get(key(small[0])).result)
  assert.ok(outcome.result,JSON.stringify(outcome))
  assert.equal(outcome.result.logical,payload+header('stress').length+start.length+end.length)
  assert.equal(outcome.result.events,rows.length)
  assert.equal(outcome.result.counts.results,payload+resultBytes)
  assert.equal(Object.values(outcome.result.counts).reduce((a,b)=>a+b,0),outcome.result.logical)
  const elapsedMs = Date.now()-began
  const beforeSmall = Date.now()
  const many = await batch(small.map(key))
  assert.ok([...many.outcomes.values()].every(v=>v.result))
  const smallMs = Date.now()-beforeSmall
  // Test the actual transport and packaged worker, including a disconnect
  // after the decoder has already started consuming a large frame.
  // 分别模拟未收到任务编号及解压过程中断开连接，验证任务槽立即释放。
  const startController = new AbortController()
  const abandoned = request('start',[key('stress')],startController.signal)
  startController.abort()
  assert.equal((await abandoned).issue,'cancelled')
  const active = await request('start',[key('stress')])
  assert.ok(active.ticket)
  const first = await request('poll',active.ticket)
  assert.ok(!first.done && first.progress?.logical>0)
  const pollController = new AbortController()
  const polling = request('poll',active.ticket,pollController.signal)
  await new Promise(resolve=>setImmediate(resolve))
  pollController.abort()
  assert.equal((await polling).issue,'cancelled')
  assert.equal((await request('poll',active.ticket)).issue,'cancelled')
  const {ticket} = await request('start',[key('stress')])
  assert.ok(ticket)
  const pending = request('poll',ticket)
  await request('cancel',ticket)
  assert.equal((await pending).issue,'cancelled')
  // A second window can replace the inventory before acknowledgement or mid-scan.
  // 旧文件仍在原位且未改写，单靠文件版本检查无法发现新清单中的冲突。
  const conflict = async id=>{
    await writeFile(path.join(root,'_no-cwd',id,'session.v'+version+'.jsonl'),header(id))
    const refreshed = await request('list')
    assert.equal(refreshed.rows.find(r=>r.id===id).unavailable,'invalid')
  }
  const pair = small.slice(0,2).map(key)
  const waiting = await request('start',pair)
  await conflict(small[0])
  const beforeLaunch = await batch(pair,undefined,waiting)
  assert.deepEqual(beforeLaunch.outcomes.get(pair[0]),{issue:'changed'})
  assert.ok(beforeLaunch.outcomes.get(pair[1]).result)
  const inFlight = await request('start',key('stress'))
  const progress = await request('poll',inFlight.ticket)
  assert.ok(!progress.done && progress.progress?.logical>0)
  await conflict('stress')
  const afterLaunch = await batch([key('stress')],undefined,inFlight)
  assert.deepEqual(afterLaunch.outcomes.get(key('stress')),{issue:'changed'})
  // Exercise both streaming passes on a summary hiding a 1 GiB tool reply.
  // 两遍流式处理同一条 1 GiB 的历史工具记录，不调用整会话接口。
  const sampleRows=historySample('__large_response__')
  sampleRows.find(e=>e.type==='compaction/summary').data.shadowedTokenCount+=Math.ceil(payload/4)-Math.ceil('__large_response__'.length/4)
  const [prefix,suffix]=sampleRows.map(row=>JSON.stringify(row)+'\n').join('').split('__large_response__')
  async function* history() {
    yield prefix
    const block=Buffer.alloc(64*1024,88)
    for (let bytes=0;bytes<payload;bytes+=block.length) yield block
    yield suffix
  }
  const isolated=path.join(root,'history-profile')
  const historyPath=await add('history',undefined,isolated)
  await pipeline(history(),createZstdCompress(),createWriteStream(historyPath,{flags:'a'}))
  let held=false
  apply({
    inject(){},on(){},effect(fn){cleanup.push(fn())},
    connection:{fetch:{register(r){route=r}}},
    get:key=>key==='sessions'?{list:()=>[]}:undefined,
    workspaceRegistry:{archivedSessionIds:[],resolveBySession(){}},
    sessionPersistence:{
      persistenceId:JSON.stringify(['jsonl',isolated]),config:{root:isolated,compression:'zstd'},list:forbidden,open:forbidden,
      async stat(){
        assert.ok(held)
        const s=await stat(historyPath,{bigint:true})
        return {revision:[s.dev,s.ino,s.size,s.mtimeNs,s.ctimeNs].join(':')}
      },
      async reserveDeletion(){
        assert.equal(held,false)
        held=true
        return {release(){held=false},delete:forbidden}
      },
    },
  })
  const original=await readFile(historyPath)
  const sample=(await request('list')).rows.find(row=>row.id==='history')
  const measured=await request('previewSlim',sample.key)
  assert.ok(measured.preview?.logicalSaved>=payload,JSON.stringify(measured))
  assert.equal((await stat(historyPath)).size,sample.disk)
  assert.deepEqual(await request('applySlim',measured.ticket),{done:true})
  const compact=(await request('list')).rows.find(row=>row.id==='history')
  assert.equal(compact.disk,measured.preview.after)
  assert.ok(compact.backup>=sample.disk)
  assert.deepEqual(await request('restoreSlim',compact.key),{done:true})
  assert.deepEqual(await readFile(historyPath),original)
  assert.equal(held,false)
  const peak = process.resourceUsage().maxRSS * 1024
  console.log({historyPreview:measured.preview})
  console.log({bytes:outcome.result.logical,compressed:row('stress').disk,elapsedMs,polls,decoderUpdates:decoded.length,
    small:small.length,smallMs,smallPolls:many.polls,baselineMiB:baseline/mib,peakProcessMiB:peak/mib})
  assert.ok(peak-baseline < 256*mib,'RSS grew by more than 256 MiB during the stress test')
} finally {
  for (const dispose of cleanup) dispose?.()
  await rm(root,{recursive:true,force:true})
}
