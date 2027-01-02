import { botReference } from '../packages/usage/bot-reference.ts'
import { createHash } from 'node:crypto'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { estimate, matchPrice, priceId, priceKey, validRule, type Price, type Rule, type Sample } from '../packages/usage/prices.ts'
import { UsageLedger, HistoryChanged } from '../packages/usage/ledger.ts'
import { detectionRecorder } from '../packages/usage/detection.ts'
import { packPage, pageSize, receivePages, type UsagePage } from '../packages/usage/wire.ts'
import { crewUsageKind } from '../packages/collaboration/assistant/core/crew-usage.ts'
import { UsageFold, historyReader } from '../packages/usage/history.ts'
import { day, PriceStore, PriceConflict } from '../packages/usage/store.ts'
import { add, createRater, directoryKey, empty, groups, mergeHistory, rate, trend } from '../packages/usage/report.ts'
import { apply } from '../packages/openvulcan/src/usage.ts'
import { dispatched, metered, meterAdapter, observeTier, recordedTier } from '../packages/usage/service-tier.ts'
import { pricePackage } from '../packages/model-catalog/pricing.ts'
import { npmVersion } from '../packages/model-catalog/runtime.ts'
import mediaPrices from '../packages/usage/media-prices.json' with { type: 'json' }
import signed from '../packages/usage/prices.json' with { type: 'json' }
import type { AccountDirectory } from '../packages/accounts/contracts.ts'

const base: Sample = { time: Date.parse('2026-12-28T01:00:00Z'), provider: 'magpie', model: 'aws-quick/smart',
  input: 100, read: 80, write: 20, output: 5, total: 205, attempt: false }
const rule: Rule = { tiers: [{ above: 0, rates: [1,2,0.5,3] }, { above: 200, rates: [2,6,1,4] }] }
const item: Price = {publisher:'Anthropic',id:'claude-opus-5-5',name:'Claude Opus 5.5',
  offers:[{...rule,currency:'USD',mode:'standard',url:'https://example.com/prices'}]}
const table = new Map([[priceId(item),item]])

test('detection usage shares pricing, pagination and cleanup without colliding with session history', async t => {
  const ledger = new UsageLedger()
  t.after(() => ledger.close())
  const read = historyReader({ persistenceId: undefined, list: async () => [], open: async () => assert.fail() }, ledger)
  ledger.replace([{ key: 'session', revision: '1', records: [base] }])
  const first = await read.page() as UsagePage
  const original = (await receivePages(first, async () => assert.fail()))()
  const record = detectionRecorder(ledger, () => assert.fail())
  const settle = () => record('job/1', base.time, base, { state: 'done', expected: 10, received: 10,
    firstMs: 200, elapsedMs: 1200, estimated: 107, serviceTier:'fast', usage: { inputTokens: 100, outputTokens: 5, cacheReadTokens: 80,
      cacheWriteTokens: 20, totalTokens: 205 } })
  settle()
  const delta = await read.page(first.cursor) as UsagePage
  assert.notEqual(delta.cursor, first.cursor)
  const updated = (await receivePages(delta, async () => assert.fail()))(original)
  const rated = createRater({ prices: [], choices: { [priceKey(base.provider,base.model)]: { custom: rule } },
    revision: '1', updated: 0, stale: false }, undefined)(updated.values())
  assert.equal(rated.routes.length, 1)
  assert.equal(rated.rows.length, 2)
  const detected = rated.rows.find(r => r.source === 'detection')!
  assert.equal(detected.cost, estimate(base,rule).cost)
  assert.equal(detected.serviceTier,'fast')
  assert.equal(detected.speed, 5)
  assert.equal(detected.latency, 200)
  assert.equal(rated.rows.reduce(add, empty()).total, 410)
  settle()
  assert.equal((await read()).cursor, delta.cursor)
  ledger.clear(delta.cursor, base.time+1)
  settle()
  assert.equal((await read()).records.length, 0)
})

test('full input including cache determines the tier per request, threshold itself stays in the lower tier',()=>{
  assert(validRule(rule))
  assert.equal(estimate(base,rule).cost,210/1e6)
  assert.equal(estimate({...base,read:81},rule).cost,391/1e6)
  assert.equal(estimate({...base,output:2000},rule).tier?.above,0)
  assert.equal(estimate(base,{tiers:[{above:0,rates:[0,0,null,1]}]}).cost,undefined)
  assert.equal(estimate(base,{tiers:[{above:0,rates:[0,0,0,0]}]}).cost,0)
  assert(!validRule({tiers:[...rule.tiers,...rule.tiers]}))
})

test('two Beijing time windows repeat weekly, ignoring holidays and year',()=>{
  const schedule: Rule = { tiers:[{above:0,rates:[0,0,0,0]}], offset:480,
    bands:[[540,720],[840,1080]].map(([start,end])=>({start:start!,end:end!,days:[1,2,3,4,5],tiers:rule.tiers})) }
  assert(validRule(schedule))
  assert(!validRule({...schedule,bands:[...schedule.bands!,...schedule.bands!]}))
  const at = (when: string) => estimate({...base,time:Date.parse(when+':00+08:00')},schedule)
  for(const hh of ['09:00','11:59','14:00','17:59']) assert.equal(at('2026-12-28T'+hh).cost,210/1e6)
  for(const hh of ['08:59','12:00','13:59','18:00']) assert.equal(at('2026-12-28T'+hh).cost,0)
  assert.equal(at('2026-12-27T10:00').cost,0)
  assert.equal(at('2026-10-01T10:00').cost,210/1e6)
  assert.equal(at('2099-01-05T10:00').cost,210/1e6)
})

test('explicit selection resolves by the same source and ID as the price picker, even with no model name',()=>{
  for (const model of [base.model,'smart','']) {
    assert.equal(matchPrice(base.provider,model,table),undefined)
    assert.equal(matchPrice(base.provider,model,table,{ref:priceId(item)}),item)
  }
  assert.equal(matchPrice(base.provider,item.id,table,{ref:'zen:removed'}),undefined)
  assert.equal(matchPrice(base.provider,item.id,table,{custom:rule}),rule)
  const legacy = {...item,legacy:['zen:former-id']}
  const catalog = new Map([[priceId(legacy),legacy]])
  assert.equal(matchPrice('opencode-go','other',catalog,{ref:'zen:former-id'}),legacy)
  assert.equal(matchPrice('opencode-go','former-id',catalog),undefined)
})

test('automatic prices recognize provider paths, display names, version separators and dated releases',()=>{
  const flash = {...item,id:'deepseek-v4.1-flash',name:'DeepSeek V4.1 Flash 1214'}
  const ultra = {...item,id:'deepseek-v4.1-flash-ultra-fast',name:'DeepSeek V4.1 Flash 1214 Ultra Fast'}
  const kimi = {...item,id:'kimi-k3.1-pro',name:'Kimi K3.1 Pro',serviceAliases:{'kimi-coding':['k3.1-pro']}}
  const qwen = {...item,id:'qwen3.8-max',name:'Qwen3.8 Max',aliases:['qwen3.8-max-0902']}
  const ergo = {...item,id:'amazon-ergo-1.0',name:'Amazon Ergo 1.0'}
  const free = {...item,id:'flint-v1.1-free',name:'Flint 1.1 Free'}
  const prices = [item,flash,ultra,kimi,qwen,free,ergo]
  const catalog = new Map(prices.map(p=>[priceId(p),p]))
  for (const [model,expected] of [
    ['Claude-Opus-5.5',item],[' Claude Opus 5.5 ',item],['anthropic/claude_opus_5_5',item],
    ['claude-opus-5-5-20261001',item],['claude-opus-5.5-2026-10-01',item],
    ['deepseek-v4.1-flash-1214',flash],['deepseek-v4.1-flash-1017',undefined],
    ['deepseek/deepseek-v4.1-flash-ultrafast',ultra],['DeepSeek V4.1 Flash 1214 Ultra Fast',ultra],
    ['moonshotai/Kimi-K3.1-Pro',kimi],['Qwen/Qwen3.8-Max-0902',qwen],['recursive/flint-v1.1:free',free],
    ['amazon/ergo-1.0',ergo],
  ] as const) assert.equal(matchPrice('third-party',model,catalog),expected,model)
  assert.equal(matchPrice('kimi-coding','k3.1-pro',catalog),kimi)
  assert.equal(matchPrice('other','k3.1-pro',catalog),undefined)
  for (const provider of ['deepseek','deepseek-account','deepseek-official']) {
    assert.equal(matchPrice(provider,'deepseek-v4.1-flash-1214',catalog),flash)
    assert.equal(matchPrice(provider,'deepseek-v4.1-flash',catalog),flash)
    assert.equal(matchPrice(provider,ultra.id,catalog),ultra)
  }
})

test('automatching requires an unambiguous variant and preserves edition, size and pricing flags',()=>{
  const clash = {...item,id:'different',name:'Claude Opus 5.5'}
  const exact = {...item,id:'claude-opus-5.5',name:'Separate edition'}
  for (const prices of [[clash,item],[item,clash]]) {
    const catalog = new Map(prices.map(p=>[priceId(p),p]))
    assert.equal(matchPrice('test','claude-opus-5.5',catalog),undefined)
    assert.equal(matchPrice('test',item.id,catalog),item)
    assert.equal(matchPrice('test','claude-opus-5.5',catalog.set(priceId(exact),exact)),exact)
  }
  for (const model of ['claude-opus-55','claude-opus-5.50','claude-opus-5.5-fast','claude-opus-5.5:free',
    'claude-opus-5.5-256k','claude-opus-5.5-pro','claude-opus-5.5-20260231','claude-opus-5.5-vision-exp',
    'claude-opus-5.5-eco','smart','latest','']) assert.equal(matchPrice('test',model,table),undefined,model)
})

test('variant estimates preserve the raw account and model key, manual overrides and snapshot changes',()=>{
  const model = 'claude-opus-5.5'
  const records = ['one','two','three'].map(provider=>({...base,provider,model}))
  const choices = { [priceKey('two',model)]:{custom:rule}, [priceKey('three',model)]:{ref:'zen:removed'} }
  const report = {prices:[item],choices,records,updated:1,stale:false,failed:0,revision:''}
  const { routes, rows } = rate(report, undefined)
  assert.equal(routes.length,3)
  assert.equal(routes.find(r=>r.account==='one')?.rule,item)
  assert.equal(routes.find(r=>r.account==='two')?.rule,rule)
  assert.equal(routes.find(r=>r.account==='three')?.rule,undefined)
  assert.equal(rows.find(r=>r.account==='one')?.cost,estimate(base,rule).cost)
  assert(rows.every(row=>row.model===model && row.key===priceKey(row.account,model)))
  assert.equal(rate({...report,prices:[]},undefined).routes.find(r=>r.account==='one')?.rule,undefined)
})

test('OpenCode accounts have separate mappings and merge only within the same service',()=>{
  const accounts = ['A','B'].map(label=>({id:'ov-account-'+label,provider:'opencode-go',label,ready:true,blocked:false}))
  const directory: AccountDirectory = {accounts,sources:[]}
  const records = ['ov-account-A','ov-account-B','opencode'].map(provider=>({...base,provider}))
  const result = rate({prices:[item],records,choices:{[priceKey('ov-account-A',base.model)]:{ref:priceId(item)}},
    updated:1,stale:false,failed:0,revision:''},directory)
  assert.equal(result.routes.find(r=>r.account==='ov-account-A')?.name,'A')
  assert(result.routes.every(r=>r.family.id==='opencode'))
  assert.equal(groups(result.rows,'providers',false).length,1)
  assert.equal(groups(result.rows,'models',false).length,3)
  assert.equal(groups(result.rows,'models',true).length,2)
  assert.equal(groups(result.rows,'accounts',true).length,3)
  const sum = result.rows.reduce(add,empty())
  assert.equal(sum.unknown,2)
  assert.equal(sum.cost,210/1e6)
  assert.equal(sum.total,615)
  const points = trend(result.rows,new Date(base.time),new Date(base.time))
  assert.equal(points.length,24)
  assert.equal(points.reduce((s,[,b])=>s+b.requests,0),3)
})

const slot = { turn: 1, step: 2 }
const usage = { inputTokens:100,outputTokens:20,cacheReadTokens:10,cacheWriteTokens:5 }
function ingest(fold:UsageFold,type:string,data:object,time=1000) {
  fold.consume({type,data,time} as Parameters<UsageFold['consume']>[0])
}
const stream = [{type:'text',time0:1500,text:'sensitive'}, {type:'chunk',time:2400,chunk:{type:'usage',usage}}]
const finish = {type:'chunk',time:2500,chunk:{type:'finish'}}
test('meter replaces duplicate settlements and preserves billable retries, without retaining content',()=>{
  const fold = new UsageFold()
  ingest(fold,'request/header',{header:{config:{model:'a',provider:'b',reasoningEffort:'high'}}})
  ingest(fold,'step/start',slot)
  ingest(fold,'assistant/attempt',{...slot,stream})
  ingest(fold,'assistant/attempt',{...slot,stream:[...stream,finish]})
  assert.equal(fold.records.length,1)
  assert.equal(fold.records[0]?.speed,20)
  assert.equal(fold.records[0]?.latency,500)
  assert.equal(fold.records[0]?.effort,'high')
  ingest(fold,'assistant/attempt',{...slot,stream})
  ingest(fold,'llm/retry-started',slot)
  ingest(fold,'assistant/message',{...slot,message:{source:{provider:'c',model:'d'}},usage:{...usage,inputTokens:9},stream})
  assert.equal(fold.records.length,3)
  assert.equal(fold.records.at(-1)?.model,'d')
  assert.equal(fold.records.at(-1)?.input,9)
  assert.equal(fold.records.at(-1)?.total,44)
  assert.equal(fold.records.at(-1)?.effort,undefined)
  assert(!JSON.stringify(fold.records).includes('sensitive'))
})

test('paged usage preserves a split session, prices and deltas without rescanning, and rejects stale continuations', async t => {
  const ledger = new UsageLedger()
  t.after(() => ledger.close())
  const records = Array.from({length:pageSize+5}, (_,i) => ({ ...base, time:1000+i, model:'m'+i%3,
    attempt:i%2===0, effort:i%2?'high':undefined, latency:i, speed:i/3 }))
  ledger.replace([{key:'a',revision:'one',records},{key:'b',revision:'one',records:[base]}])
  let scans = 0
  const read = historyReader({list:async()=>{scans++;return []}} as unknown as Parameters<typeof historyReader>[0],ledger)
  const wire = (value: unknown): UsagePage => JSON.parse(JSON.stringify(value))
  const page = wire(await read.page())
  assert(page.next)
  assert.equal(page.chunks[0]![2].length,pageSize)
  const apply = await receivePages(page, async pos => wire(read.more(undefined,page.cursor,pos)))
  const initial = apply()
  assert.equal(scans,1)
  const pricing = {prices:[item],choices:{[priceKey('magpie','m1')]:{custom:rule}},revision:'1',stale:false,updated:1}
  const rater = createRater(pricing,undefined)
  assert.deepEqual(rater(initial.values()),rater(mergeHistory(undefined,await read()).values()))
  assert.throws(()=>read.more(undefined,page.cursor,[-1,0]),HistoryChanged)
  const old = ledger.lookup()('a')!.token
  ledger.replace([{key:'a',revision:'two',previous:old,records:records.slice(1)}])
  const delta = wire(await read.page(page.cursor))
  assert(delta.next)
  const update = await receivePages(delta,async pos=>wire(read.more(page.cursor,delta.cursor,pos)))
  const merged = update(initial)
  assert(initial.has(old) && !merged.has(old))
  assert.deepEqual(rater(merged.values()),rater(mergeHistory(undefined,await read()).values()))
  assert(!('chunks' in await read.page(delta.cursor)))
  ledger.clear(delta.cursor,1001)
  assert.throws(()=>read.more(page.cursor,delta.cursor,delta.next!),HistoryChanged)
})

test('skip fork prefixes, deduplicate scans, page through the log and retain deleted sessions',async()=>{
  let opens=0,closed=0,revision=1
  const events = Array.from({length:258},(_,step)=>({type:'assistant/message',data:{turn:1,step,stream,message:{}},time:1000}))
  const read = historyReader({
    list:async()=>revision?[{header:{id:'a'},revision},{header:{id:'broken'},revision}]:[],
    open:async(id:string)=>{
      if(id==='broken')throw new Error('unavailable')
      opens++
      return {inheritedEventCount:1,read:async(n:number,max:number)=>({events:events.slice(n,n+Math.min(64,max))}),close:async()=>{closed++}}
    },
  } as unknown as Parameters<typeof historyReader>[0])
  const [one,two] = await Promise.all([read(),read()])
  assert.equal(one,two)
  assert.equal(one.records.length,257)
  assert.equal(one.failed,1)
  await read()
  assert.equal(opens,1)
  revision++
  await read()
  assert.equal(closed,2)
  revision=0
  assert.equal((await read()).records.length,257)
})

test('incremental sessions handle replacement, failures, retries, deletion and missed snapshots', async () => {
  const live = new Map([['privateA',1],['privateB',1]])
  let offline = false, opens = 0
  const read = historyReader({
    list: async () => [...live].map(([id,revision]) => ({header:{id},revision})),
    open: async (id: string) => {
      opens++
      if (offline && id==='privateB') throw new Error('offline')
      const data = {turn:1,step:1,stream:[],message:{source:{provider:'opencode-go',model:item.id}},
        usage:{inputTokens:live.get(id),outputTokens:5,cacheReadTokens:4,cacheWriteTokens:3}}
      return { inheritedEventCount: 1, read: async (offset: number) => {
        if (offset === 2) return {events:[]}
        assert.equal(offset,1)
        return {events:[{type:'assistant/message',data,time:id==='privateA'?2:1}]}
      }, close: async()=>{} }
    },
  } as unknown as Parameters<typeof historyReader>[0])
  const pricing = { prices:[item],choices:{},revision:'',updated:1,stale:false }
  const compute = createRater(pricing, undefined)
  const first = await read()
  assert(!JSON.stringify(first).includes('private'))
  let blocks = mergeHistory(undefined,first)
  const original = compute(blocks.values())
  assert.equal((await read(first.cursor)).records.length,0)
  assert.equal(opens,2)
  live.set('privateB',3)
  const change = await read(first.cursor)
  assert.equal(change.records.length,1)
  assert.equal(opens,3)
  blocks = mergeHistory(blocks,change)
  const changed = compute(blocks.values())
  assert.equal(changed.rows[0],original.rows[0])
  assert.equal(changed.rows[1]?.input,3)
  const full = rate({ ...pricing,...await read() },undefined)
  assert.deepEqual(changed,full)
  const dir = (name: string) => ({ sources:[{ id:'opencode-go',name,originalLabel:name }], accounts:[] } as unknown as AccountDirectory)
  assert.notEqual(directoryKey(dir('old')),directoryKey(dir('new')))
  const repriced = createRater({...pricing,prices:[]},dir('new'))(blocks.values())
  assert.equal(repriced.rows[0]?.name,'new')
  assert.equal(repriced.rows.reduce(add,empty()).unknown,2)
  offline = true
  live.set('privateB',4)
  const broken = await read(change.cursor)
  assert.equal(broken.failed,1)
  assert.equal(broken.cursor,change.cursor)
  assert.equal(broken.records.length,0)
  assert.equal(compute(blocks.values()).rows.length,2)
  offline = false
  const repaired = await read(broken.cursor)
  blocks = mergeHistory(blocks,repaired)
  assert.equal(compute(blocks.values()).rows[1]?.input,4)
  live.delete('privateA')
  const deleted = await read(repaired.cursor)
  assert.equal(deleted.records.length,0)
  assert.equal(deleted.cursor,repaired.cursor)
  const catchUp = await read(first.cursor)
  assert.equal(catchUp.removed,undefined)
  assert.deepEqual(mergeHistory(undefined,catchUp),blocks)
  assert.equal(compute(blocks.values()).rows.length,2)
})

test('native reservations reject an unsaved log and release its lock before retry', async t => {
  const dir = await mkdtemp(join(tmpdir(),'ov-native-usage-'))
  const previous = process.env.DSH_HOME
  process.env.DSH_HOME = dir
  const cleanup: (() => void)[] = []
  t.after(async () => {
    for (const dispose of cleanup) dispose()
    if (previous === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previous
    await rm(dir,{ recursive:true,force:true })
  })
  t.mock.method(globalThis,'fetch',async () => new Response(null,{status:503}))
  let fail = true, locks = 0, removed = false
  const storage = {
    persistenceId:'fixture',
    async list() { return [] },
    async stat() { return {header:{id:'a'}, revision:1} },
    async open() {
      assert.equal(locks,1)
      if (fail) throw new Error('transient')
      return { inheritedEventCount:0,read:async(offset:number)=>({ events:offset ? [] :
        [{type:'assistant/message',data:{turn:1,step:1,stream,usage,message:{}},time:100}]
      }),close:async()=>{} }
    },
    async reserveDeletion(_id:string) {
      locks++
      return { async release(){ locks-- }, async delete(){ removed=true; locks-- } }
    },
  }
  const original = storage.reserveDeletion
  let handle!: (request: Request) => Promise<Response>
  apply({
    inject(){},provide(){},get(){},on(){},sessionPersistence:storage,connection:{fetch:{register(input:{fetch: typeof handle}){handle=input.fetch}}},
    effect(fn: () => () => void) { const off = fn(); if (off) cleanup.push(off) },
  } as unknown as Parameters<typeof apply>[0])
  const ready = await handle(new Request('http://localhost/', {
    method:'POST', headers:{'x-openvulcan':'1'},body:JSON.stringify({action:'list'}),
  }))
  assert.equal(ready.status,200)
  await assert.rejects(storage.reserveDeletion('a'),/usage could not be saved/)
  assert.equal(locks,0)
  assert.equal(removed,false)
  fail = false
  await (await storage.reserveDeletion('a')).delete()
  assert.equal(removed,true)
  for (const dispose of cleanup.splice(0)) dispose()
  assert.equal(storage.reserveDeletion,original)
  const {UsageLedger} = await import('../packages/usage/ledger.ts')
  const ledger = new UsageLedger(join(dir,'openvulcan','usage'), storage.persistenceId)
  try { assert.equal(ledger.snapshot(new Map()).blocks.size,1) } finally { ledger.close() }
})

test('usage endpoint acknowledges committed prices independently of history and isolates damaged files', async t => {
  const dir = await mkdtemp(join(tmpdir(),'ov-usage-endpoint-'))
  const previous = process.env.DSH_HOME
  const cleanup: (() => void)[] = []
  t.after(async () => {
    for (const off of cleanup) off()
    if (previous === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previous
    await rm(dir,{recursive:true,force:true})
  })
  process.env.DSH_HOME = dir
  t.mock.method(globalThis,'fetch',async () => new Response(null,{status:503}))
  let handle!: (req: Request) => Promise<Response>
  let fail = false
  let observed
  apply({
    inject() {},
    provide() {},
    get() {},
    on() {},
    sessionPersistence: {
      async list() { if (fail) throw new Error('offline'); return [{ header:{id:'a'},revision:1 }] },
      async open() {
        observed = await (await call({action:'progress'})).json()
        return { inheritedEventCount:0,read:async(offset:number)=>({
        events:offset ? [] : [{type:'assistant/message',data:{turn:1,step:1,stream,usage,message:{}},time:100}]
      }),close:async()=>{} } },
    },
    connection:{fetch:{register(input: { fetch: typeof handle }) { handle = input.fetch }}},
    effect(fn: () => () => void) { const off = fn(); if (off) cleanup.push(off) },
  } as unknown as Parameters<typeof apply>[0])
  const call = (body: object) => handle(new Request('http://localhost/', {
    method:'POST', headers:{'x-openvulcan':'1'},body:JSON.stringify(body),
  }))
  const first = await (await call({action:'list'})).json()
  assert.deepEqual(observed, { completed: 0, total: 1 })
  assert.equal(await (await call({action:'progress'})).json(), null)
  assert.equal(first.records.length,1)
  const paged = await (await call({action:'list',paged:true})).json()
  assert(!paged.records && paged.chunks.length === 1 && paged.cursor === first.cursor)
  assert.equal((await call({action:'page',snapshot:'old',next:[0,0]})).status,409)
  const poll = {action:'list', cursor:first.cursor, priceVersion:first.priceVersion}
  const same = await (await call(poll)).json()
  assert(!same.records && !same.prices)
  fail = true
  const edit = {action:'save',key:priceKey('a','m'),choice:{custom:rule},revision:first.revision}
  const saved = await (await call(edit)).json()
  assert(saved.revision && !saved.records)
  assert.equal((await call(poll)).status,500)
  assert.equal(await (await call({action:'progress'})).json(), null)
  assert.equal((await call(edit)).status,409)
  assert.equal((await call({...edit,key:'bad'})).status,400)
  fail = false
  const prices = await (await call(poll)).json()
  assert(!prices.records)
  assert.equal(prices.revision,saved.revision)
  const file = join(dir,'openvulcan','usage','matches.json')
  const valid = await readFile(file,'utf8')
  await writeFile(file,'{')
  for (const action of ['list','refresh']) {
    const damaged = await (await call({action})).json()
    assert(damaged.invalidMatches)
    assert.equal(damaged.records.length,1)
  }
  assert.equal((await call(edit)).status,500)
  assert.equal(await readFile(file,'utf8'),'{')
  await writeFile(file,valid)
  assert.equal((await (await call(poll)).json()).revision,saved.revision)
  assert.equal((await call({action:'clear',ticket:'invalid'})).status,409)
  assert.equal((await call({action:'previewClear',before:Date.now()+60000,cursor:first.cursor})).status,400)
  assert.equal((await call({action:'previewClear',before:'all',cursor:'stale'})).status,409)
  const empty = await (await call({action:'previewClear',before:100,cursor:first.cursor})).json()
  assert.equal(empty.requests,0)
  assert(!empty.ticket)
  const preview = await (await call({action:'previewClear',before:101,cursor:first.cursor})).json()
  assert.equal(preview.requests,1)
  assert.equal(preview.tokens,first.records[0].total)
  const clear = {action:'clear',ticket:preview.ticket}
  assert.equal((await call(clear)).status,204)
  assert.equal((await call(clear)).status,409)
  assert.equal((await (await call({action:'list'})).json()).records.length,0)
  assert.equal(await readFile(file,'utf8'),valid)
})

test('separate processes serialize price edits, reject stale revisions and recover an abandoned lock', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'ov-edits-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const store = new PriceStore(dir)
  await store.init()
  const run = (source: string, ...args: string[]) => promisify(execFile)(process.execPath,
    ['--import','tsx','--input-type=module','-e',source,dir,...args], { timeout: 10000 })
  await run(`import { withFileLock } from '@deepseek-ai/dsh-atomic-write'
    import { join } from 'node:path'
    await withFileLock(join(process.argv[1], 'matches.json'), async () => process.exit(0))`)
  const choice = { custom: rule }
  const edit = (key: string) => run(`
    import { PriceStore, PriceConflict } from './packages/usage/store.ts'
    const store = new PriceStore(process.argv[1])
    try { await store.set(process.argv[2], JSON.parse(process.argv[3]), ''); console.log('saved') }
    catch (error) { if (!(error instanceof PriceConflict)) throw error; console.log('conflict') }
  `, key, JSON.stringify(choice))
  const keys = ['alpha','beta'].map(id => priceKey('web', id))
  const results = await Promise.all(keys.map(edit))
  assert.deepEqual(results.map(r => r.stdout.trim()).sort(), ['conflict', 'saved'])
  const one = await store.view()
  const lost = keys.find(k => !one.choices[k])!
  const two = await store.set(lost, choice, one.revision)
  assert.deepEqual(Object.keys((await store.view()).choices).sort(), keys)
  await assert.rejects(new PriceStore(dir).set(lost, null, one.revision), PriceConflict)
  const pair = await Promise.allSettled([store.set(lost, null, two.revision), new PriceStore(dir).set(lost, choice, two.revision)])
  assert.equal(pair.filter(r => r.status === 'fulfilled').length, 1)
  assert.equal(!!(await store.view()).choices[lost], pair[1].status === 'fulfilled')
})

test('unreadable matching rules never block metrics or get overwritten', async t => {
  const dir = await mkdtemp(join(tmpdir(),'ov-damage-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const store = new PriceStore(dir)
  await store.init()
  const file = join(dir, 'matches.json')
  assert.equal((await store.view()).invalidMatches, false)
  for (const content of ['{','null','{}','{"version":0,"revision":"old","choices":{}}','{"revision":"old","choices":[]}','{"revision":"x","choices":{"bad":{}}}']) {
    await writeFile(file,content)
    const view = await store.view()
    assert(view.invalidMatches)
    const record = { ...base, model: view.prices[0]!.id }
    const report = rate({ ...view, records: [record], failed: 0 }, undefined)
    assert.equal(report.rows.reduce(add,empty()).unknown,1)
    await assert.rejects(store.set(priceKey('web','x'),null,''))
    assert.equal(await readFile(file,'utf8'),content)
  }
})

test('local selections persist separately, reject stale writers and keep last good prices on stale refresh',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'ov-usage-'))
  t.after(()=>rm(dir,{recursive:true,force:true}))
  let calls=0
  const store=new PriceStore(dir,async()=>{calls++;return 'unrecognized'})
  const start=store.snapshot.updated
  await store.init(start)
  const current=await store.view()
  const price = current.prices.find(p=>p.id==='claude-opus-5-5')!
  const key = priceKey(base.provider,base.model)
  await store.set(key,{ref:priceId(price)},current.revision)
  await assert.rejects(store.set(key,null,current.revision))
  await store.refresh(false,start+day-1)
  assert.equal(calls,0)
  await Promise.all([store.refresh(false,start+day),store.refresh(false,start+day)])
  await store.refresh(false,start+day+1)
  assert.equal(calls,1)
  assert.equal((await store.view()).stale,true)
  assert.equal(store.snapshot.updated,start)
  const restart=new PriceStore(dir)
  await restart.init(start+day)
  const saved=await restart.view()
  assert.deepEqual(saved.choices[key],{ref:priceId(price)})
  await restart.set(key,null,saved.revision)
  assert.equal((await restart.view()).choices[key],undefined)
})

test('pricing version reuses unchanged lists and still includes local edits and status fields', () => {
  const store = new PriceStore('')
  const view = { ...store.snapshot, stale: false, revision: '', choices: {}, invalidMatches: false }
  const hash = (data: unknown) => createHash('sha256').update(JSON.stringify(data)).digest('base64url')
  let reads = 0
  const counted = { ...view, prices: new Proxy(view.prices, { get(target, prop) {
    if (prop === 'toJSON') reads++
    return Reflect.get(target, prop)
  } }) }
  assert.equal(store.priceVersion(counted), hash(view))
  assert.equal(store.priceVersion({ ...counted }), hash(view))
  assert.equal(reads, 1)
  for (const change of [{ stale: true }, { invalidMatches: true }, { revision: 'changed' },
    { choices: { [priceKey('p', 'id')]: { ref: priceId(view.prices[0]!) } } }, { media: [] }, { prices: [] }]) {
    const next = { ...view, ...change }
    assert.equal(store.priceVersion(view), hash(view))
    assert.equal(store.priceVersion(next), hash(next))
  }
})

test('disposing usage cancels pricing refresh and discards late successful responses', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'ov-pricing-stop-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  let resolve!: (page: string) => void
  const response = new Promise<string>(done => { resolve = done })
  const signals: AbortSignal[] = []
  const store = new PriceStore(dir, async (_, signal) => { signals.push(signal); return response })
  await store.init()
  const pending = store.refresh(true, signed.updated + day)
  store.dispose()
  resolve(JSON.stringify({ name: pricePackage, version: npmVersion(signed.version),
    openvulcanPrices: JSON.stringify(signed), openvulcanMediaPrices: JSON.stringify(mediaPrices) }))
  await pending
  await store.refresh(true)
  assert.equal(signals.length, 1)
  assert(signals[0]!.aborted)
  await assert.rejects(readFile(join(dir, 'official-prices.json')), { code: 'ENOENT' })
})

test('signed official prices are cached offline, with metadata and signature checks before promotion', async t=>{
  const dir=await mkdtemp(join(tmpdir(),'ov-official-'))
  t.after(()=>rm(dir,{recursive:true,force:true}))
  const meta = { name:pricePackage, version:npmVersion(signed.version), openvulcanPrices:JSON.stringify(signed),
    openvulcanMediaPrices:JSON.stringify(mediaPrices) }
  const valid = JSON.stringify(meta)
  let body = valid
  const store = new PriceStore(dir,async url=>{
    assert.equal(new URL(url).hostname,'registry.npmjs.org')
    return body
  })
  const now = signed.updated + day
  await store.init(now)
  await store.refresh(false,now)
  const cache = join(dir,'official-prices.json')
  const saved = await readFile(cache,'utf8')
  assert.equal((await store.view()).stale,false)
  for (const change of [{name:'wrong'}, {version:'0.0.0'},
    {openvulcanMediaPrices:undefined}, {openvulcanMediaPrices:JSON.stringify({...mediaPrices,updated:now})},
    {openvulcanPrices:JSON.stringify({...signed,updated:now})}]) {
    body = JSON.stringify({...meta,...change})
    await store.refresh(true,now)
    assert.equal((await store.view()).stale,true)
    assert.equal(await readFile(cache,'utf8'),saved)
  }
  let calls = 0
  const offline = new PriceStore(dir,async()=>{ calls++; return valid })
  await offline.init(now)
  await offline.refresh(false,now+day-1)
  assert.equal(calls,0)
  assert.deepEqual(offline.snapshot,store.snapshot)
  await writeFile(cache,'{}')
  const retry = new PriceStore(dir)
  await retry.init(now)
  assert.equal((await retry.view()).stale,true)
  assert.deepEqual(retry.snapshot,offline.snapshot)
})

test('cache writes use the five-minute price for automatic and manual matches without modifying catalog rates',()=>{
  const choices = { [priceKey(base.provider,base.model)]: { ref:priceId(item) } }
  const tier = {above:0,rates:[1,2,0.5,null] as const,writeByTTL:{'1h':8,'5m':5}}
  const price:Price = {...item,offers:[{...item.offers[0]!,tiers:[{...tier,rates:[...tier.rates]}]}]}
  const rater = createRater({prices:[price],choices,revision:'',updated:0,stale:false},undefined)
  const {rows} = rater([[base],[{...base,model:price.id,source:'detection'}]])
  for (const row of rows) {
    assert.equal(row.tier?.rates[3],5)
    assert.equal(row.cost,(base.input + base.output*2 + base.read*0.5 + base.write*5)/1e6)
  }
  assert.equal(rows.reduce(add,empty()).unknown,0)
  assert.equal(rows.reduce(add,empty()).cost,500/1e6)
  assert.equal(price.offers[0]!.tiers[0]!.rates[3],null)
  assert.deepEqual(price.offers[0]!.tiers[0]!.writeByTTL,{'1h':8,'5m':5})
})

test('reference-only durations never fill a missing rate or override an explicit zero',()=>{
  const calc = (writeByTTL:Record<string,number>, fixed:number|null=null, write=base.write)=>
    estimate({...base,write},{tiers:[{above:0,rates:[0,0,0,fixed],writeByTTL}]})
  assert.equal(calc({'1h':8}).cost,undefined)
  assert.equal(calc({'30m':3,'12h':6}).cost,undefined)
  assert.equal(calc({'1h':8},null,0).cost,0)
  assert.equal(calc({'1h':8,'5m':0}).cost,0)
  assert.equal(calc({'5m':5},0).cost,0)
  assert.equal(calc({'5m':5},2).cost,base.write*2/1e6)
})

test('service, real tier, total prompt and time resolve per settlement with publisher aliases',()=>{
  const data = new PriceStore('').snapshot
  const pricing = {...data, choices:{}, revision:'',stale:false}
  const rater = createRater(pricing,undefined,8)
  function bill(model:string, change:Partial<Sample>={}) {
    return rater([[{...base,model,write:0,effort:'high',...change}]]).rows[0]!
  }
  const gpt='openai/gpt-6.2-astra'
  const standard=bill(gpt,{input:271920})
  assert.equal(standard.tier?.above,0)
  assert.equal(bill(gpt,{input:271921}).tier?.above,272000)
  assert.equal(bill('claude-haiku-5.5',{input:99920}).tier?.above,0)
  assert.equal(bill('claude-haiku-5.5',{input:99921}).tier?.above,100000)
  for (const input of [99919,99920]) {
    const row = bill('claude-haiku-5.5',{input,write:1})
    assert.equal(row.tier?.above, input===99919 ? 0 : 100000)
    assert.notEqual(row.cost,undefined)
    assert.equal(row.tier?.rates[3],row.tier?.writeByTTL?.['5m'])
  }
  const tiers = ['fast','priority','ultrafast','standard'] as const
  const mixed = rater([tiers.map(serviceTier=>({...base,model:gpt,serviceTier,effort:'low',write:0}))])
  assert.equal(mixed.routes.length,1)
  const cost = (mode:typeof tiers[number])=>mixed.rows.find(r=>r.serviceTier===mode)!.cost!
  assert(cost('fast')>cost('standard'))
  assert.equal(cost('fast'),cost('priority'))
  assert(cost('ultrafast')>cost('fast'))
  assert.equal(bill(gpt,{effort:'ultrafast'}).cost,cost('standard'))
  const regular = Date.parse('2027-04-01T00:00:00+08:00')
  assert.equal(bill('hy4',{time:regular}).cost!,bill('hy4',{time:regular-1}).cost!*2)
  assert.equal(bill('muse-ember-1.0',{input:199921}).tier?.above,200000)
  assert.equal(bill('muse-ember-1.1',{input:199921}).tier?.above,0)
  assert.equal(bill('kimi-k3',{provider:'moonshotai-cn'}).offer?.currency,'CNY')
  assert.equal(bill('kimi-k3').offer?.currency,'USD')
  assert.equal(bill('k3',{provider:'kimi-coding'}).cost,bill('kimi-k3').cost)
  assert.equal(bill('k3',{provider:'other'}).cost,undefined)
  const time = Date.parse('2027-03-01T08:00:00Z')
  assert(bill(gpt,{time,serviceTier:'ultrafast'}).cost! > bill(gpt,{time:time-1,serviceTier:'ultrafast'}).cost!)
  assert.equal(bill('gpt-5.5',{input:272001,serviceTier:'priority'}).cost,undefined)
  assert.equal(bill('gpt-6.3-astra',{serviceTier:'ultrafast'}).cost,undefined)
  assert.equal(bill(gpt,{serviceTier:'unknown'}).cost,undefined)
  assert(bill('MiniMax-M4-Highspeed').cost! > bill('MiniMax-M4').cost!)
  const routed = bill('DeepSeek-V4.1-Flash-1017',{provider:'qwen-token-plan'})
  assert.equal(routed.band,true)
  assert.equal(routed.cost,bill('deepseek-flash').cost)
  const cn = bill('deepseek-flash',{provider:'deepseek-account'})
  assert.equal(cn.offer?.currency,'CNY')
  assert.equal(cn.cost,estimate(cn,cn.offer).cost!/8)
  const scoped = bill('deepseek-v4-flash-vision-exp',{provider:'deepseek'})
  assert(scoped.cost)
  assert.equal(bill('deepseek-v4-flash-vision-exp').cost,undefined)
  assert.equal(bill('fake/unknown-model').cost,undefined)
  const table = new Map(data.prices.map(p=>[priceId(p),p]))
  assert.equal(matchPrice('test','',table,{ref:'zen:claude-opus-5-5'}),matchPrice('test','claude-opus-5.5',table))
  assert.equal(matchPrice('test','',table,{ref:'deepseek:deepseek-flash'}),matchPrice('test','deepseek-flash',table))
})

test('concurrent streams isolate dispatched tiers, prefer provider confirmations and preserve old usage shapes',async()=>{
  let release!: () => void
  const wait=new Promise<void>(resolve=>{ release=resolve })
  async function* sample(mode:string) {
    dispatched({service_tier:mode})
    if (mode==='fast') await wait
    else {
      observeTier({type:'response.completed',response:{service_tier:'default'}})
      release()
    }
    yield {type:'usage' as const, usage}
  }
  const [a,b]=await Promise.all(['fast','ultrafast'].map(mode=>Array.fromAsync(metered(sample(mode)))))
  const bill = a?.find(c=>c.type==='usage')
  assert.equal(recordedTier(bill?.usage),'fast')
  assert.equal(recordedTier(b?.find(c=>c.type==='usage')?.usage),'standard')
  assert.equal(recordedTier(usage),undefined)
  const fold=new UsageFold()
  ingest(fold,'request/header',{header:{config:{model:'a',provider:'b',reasoningEffort:'medium'}}})
  ingest(fold,'assistant/message',{...slot,message:{},usage,stream:[{type:'chunk',time:1100,chunk:bill}]})
  assert.equal(fold.records[0]?.serviceTier,'fast')
  assert.equal(fold.records[0]?.effort,'medium')
  const ledger = new UsageLedger()
  try {
    ledger.replace([{key:'t',revision:'1',records:[...fold.records,base]}])
    const read = historyReader({persistenceId:undefined,list:async()=>[],open:async()=>assert.fail()},ledger)
    const page=await read.page() as UsagePage
    const blocks=(await receivePages(JSON.parse(JSON.stringify(page)),async()=>assert.fail()))()
    assert.deepEqual([...blocks.values()].flat().map(r=>r.serviceTier),['fast',undefined])
  } finally { ledger.close() }
})

test('metering covers prepared and direct Codex calls, ignores other routes and restores the adapter',async()=>{
  async function* stream() {
    dispatched({service_tier:'priority'})
    yield {type:'usage' as const,usage}
  }
  const prepareCall = async()=>({stream})
  const adapter = {stream,prepareCall} as unknown as Parameters<typeof meterAdapter>[0]
  const detach = meterAdapter(adapter,'codex')
  const options = {provider:'codex',model:'test',messages:[]}
  const prepared = await adapter.prepareCall(options.provider,options.model)
  const other = await adapter.prepareCall('other',options.model)
  for (const call of [adapter,prepared]) {
    const events=await Array.fromAsync(call.stream(options))
    assert.equal(recordedTier(events.find(e=>e.type==='usage')?.usage),'priority')
  }
  assert.equal(other.stream,stream)
  const events = await Array.fromAsync(adapter.stream({...options,provider:'other'}))
  assert.equal(recordedTier(events.find(e=>e.type==='usage')?.usage),undefined)
  detach()
  assert.equal(adapter.stream,stream)
  assert.equal(adapter.prepareCall,prepareCall)
})

test('Bot accounting follows each turn across settlement and the compact page wire',async()=>{
  const fold = new UsageFold('s', undefined, (id,data) =>
    id==='s' && (data as {group?:boolean}).group ? 'botGroup' : undefined)
  const settle = (meter:UsageFold,turn:number,kind:string,group=false)=>{
    const step = {turn,step:1}
    ingest(meter,'turn/start',{turn})
    ingest(meter,'user/message',{source:{kind},group})
    ingest(meter,'user/message',{source:{kind:'time-context'}})
    ingest(meter,'request/header',{header:{config:{model:'m',provider:'p'}}})
    ingest(meter,'assistant/attempt',{...step,stream})
    ingest(meter,'assistant/message',{...step,message:{},usage,stream})
  }
  settle(fold,1,'cobot')
  settle(fold,2,'user')
  settle(fold,3,'cobot-crew-agent')
  settle(fold,4,'cobot-crew-agent',true)
  settle(fold,5,'openvulcan-task')
  const main = new UsageFold('owner','openvulcan-assistant')
  settle(main,1,'user')
  settle(main,2,'schedule')
  settle(main,3,'cobot-result')
  const records = [...fold.records,...main.records]
  const kinds = ['botTask',undefined,'botAgent','botGroup','botTask','botMain','botAutomation','botService']
  assert.deepEqual(records.map(r=>r.botKind),kinds)
  assert.deepEqual(records.map(r=>r.source),kinds.map(k=>k && 'collaboration'))
  const page = packPage({cursor:'a',failed:0,blocks:[{token:'s',records}]})
  const unpack = await receivePages(JSON.parse(JSON.stringify(page)),async()=>assert.fail())
  const rows = unpack().get('s')!
  assert.deepEqual(rows.map(r=>r.botKind),kinds)
  assert(rows.every(r=>!r.serviceTier && !r.media))
  assert.equal(rows.reduce((n,r)=>n+r.total,0),records.reduce((n,r)=>n+r.total,0))
})

test('native Bot workspace turns keep their category when replayed without an active assistant',()=>{
  const saved = [crewUsageKind('room','member'),crewUsageKind('member','member'),
    crewUsageKind('room','member','job'),'unrecognized']
  const cold = new UsageFold('resumed')
  for (const [turn,botKind] of saved.entries()) {
    ingest(cold,'turn/start',{turn})
    const source = JSON.parse(JSON.stringify({kind:'cobot-crew-agent',botKind}))
    ingest(cold,'user/message',{source})
    ingest(cold,'request/header',{header:{config:{model:'m',provider:'p'}}})
    ingest(cold,'assistant/message',{turn,step:1,message:{},usage,stream})
  }
  assert.deepEqual(cold.records.map(r=>r.botKind),['botGroup','botAgent','botTask','botAgent'])
})

test('Bot run details use the same filtered samples and retain only opaque references across the page wire',async()=>{
  const run = botReference('crew:private-room:22')!
  const fold = new UsageFold('s',undefined,(_,data)=> (data as {selected?:boolean}).selected ? {kind:'botTask',ref:run} : undefined)
  for (const [turn,source] of [
    {kind:'cobot-crew-agent',botKind:'botGroup',botRef:run},
    {kind:'cobot-crew-agent',botKind:'botGroup',botRef:'invalid!'},
    {kind:'user'}, {kind:'user'},
  ].entries()) {
    ingest(fold,'turn/start',{turn})
    ingest(fold,'user/message',{source,selected:turn===2})
    ingest(fold,'request/header',{header:{config:{model:'m',provider:'p'}}})
    ingest(fold,'assistant/message',{turn,step:1,message:{},usage,stream})
  }
  const page = JSON.stringify(packPage({cursor:'x',failed:0,blocks:[{token:'r',records:fold.records}]}))
  assert(!page.includes('private-room'))
  const unpack = await receivePages(JSON.parse(page),async()=>assert.fail())
  const rows = unpack().get('r')!
  assert.deepEqual(rows.map(r=>r.botRef),[run,undefined,run,undefined])
  const selected = rows.filter(r=>r.botKind==='botGroup')
  const byRun = groups(selected as import('../packages/usage/report.ts').Row[], 'botRuns',false)
  assert.equal(byRun.length,2)
  assert.equal(byRun.reduce((n,r)=>n+r.sum.total,0),selected.reduce(add,empty()).total)
})

test('request details report only estimated input sizes, never duplicating totals or retaining context text',async()=>{
  const fold = new UsageFold('owner','openvulcan-assistant')
  ingest(fold,'turn/start',{turn:1})
  ingest(fold,'request/header',{header:{config:{model:'m',provider:'p'},tools:[{name:'sensitive_tool'}]}})
  ingest(fold,'user/message',{source:{kind:'ovbot-memory-context'},content:[{type:'text',text:'sensitive_context'}]})
  ingest(fold,'assistant/message',{turn:1,step:1,message:{},usage,stream})
  ingest(fold,'user/message',{source:{kind:'cobot-withdrawn'}})
  ingest(fold,'assistant/message',{turn:1,step:2,message:{},usage,stream})
  const json = JSON.stringify(packPage({cursor:'a',failed:0,blocks:[{token:'s',records:fold.records}]}))
  assert(!json.includes('sensitive'))
  const unpack = await receivePages(JSON.parse(json),async()=>assert.fail())
  const rows = unpack().get('s')!
  assert.equal(rows.length,2)
  assert(rows.some(r=>r.estimatedContext && r.estimatedTools))
  assert.equal(rows.filter(r=>r.estimatedContext).length,1)
  assert(rows.every(r=>r.total===usage.inputTokens+usage.outputTokens+usage.cacheReadTokens+usage.cacheWriteTokens))
})
