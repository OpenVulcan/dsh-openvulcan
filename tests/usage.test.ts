import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { estimate, matchPrice, priceId, priceKey, validRule, type Price, type Rule, type Sample } from '../packages/usage/prices.ts'
import { UsageFold, historyReader } from '../packages/usage/history.ts'
import { day, PriceStore } from '../packages/usage/store.ts'
import { add, empty, groups, rate, trend } from '../packages/usage/report.ts'
import { parseZen, parseDeepSeek } from '../packages/usage/reference.ts'
import type { AccountDirectory } from '../packages/accounts/contracts.ts'

const base: Sample = { time: Date.parse('2026-12-28T01:00:00Z'), provider: 'magpie', model: 'aws-quick/smart',
  input: 100, read: 80, write: 20, output: 5, total: 205, attempt: false }
const rule: Rule = { tiers: [{ above: 0, rates: [1,2,0.5,3] }, { above: 200, rates: [2,6,1,4] }] }
const item: Price = {...rule, source:'zen', id:'claude-opus-5-5', name:'Claude Opus 5.5'}
const table = new Map([[priceId(item),item]])

test('full input including cache determines the tier per request, threshold itself stays in the lower tier',()=>{
  assert(validRule(rule))
  assert.equal(estimate(base,rule).cost,210/1e6)
  assert.equal(estimate({...base,read:81},rule).cost,391/1e6)
  assert.equal(estimate({...base,output:2000},rule).tier?.above,0)
  assert.equal(estimate(base,{tiers:[{above:0,rates:[0,0,null,1]}]}).cost,undefined)
  assert.equal(estimate(base,{tiers:[{above:0,rates:[0,0,0,0]}]}).cost,0)
  assert(!validRule({tiers:[...rule.tiers,...rule.tiers]}))
})

test('two Beijing time windows, weekdays, holiday overrides and unknown calendar',()=>{
  const schedule: Rule = { tiers:[{above:0,rates:[0,0,0,0]}], cnHolidays:true, offset:480,
    bands:[[540,720],[840,1080]].map(([start,end])=>({start:start!,end:end!,days:[1,2,3,4,5],tiers:rule.tiers})) }
  assert(validRule(schedule))
  assert(!validRule({...schedule,bands:[...schedule.bands!,...schedule.bands!]}))
  const at = (when: string) => estimate({...base,time:Date.parse(when+':00+08:00')},schedule)
  for(const hh of ['09:00','11:59','14:00','17:59']) assert.equal(at('2026-12-28T'+hh).cost,210/1e6)
  for(const hh of ['08:59','12:00','13:59','18:00']) assert.equal(at('2026-12-28T'+hh).cost,0)
  assert.equal(at('2026-12-27T10:00').cost,0)
  assert.equal(at('2026-10-01T10:00').cost,0)
  assert.equal(at('2099-01-05T10:00').cost,undefined)
})

test('explicit selection resolves by the same source and ID as the price picker, even with no model name',()=>{
  for (const model of [base.model,'smart','']) {
    assert.equal(matchPrice(base.provider,model,table),undefined)
    assert.equal(matchPrice(base.provider,model,table,{ref:priceId(item)}),item)
  }
  assert.equal(matchPrice(base.provider,item.id,table,{ref:'zen:removed'}),undefined)
  assert.equal(matchPrice(base.provider,item.id,table,{custom:rule}),rule)
  const direct = {...item,source:'deepseek' as const,id:'deepseek-flash'}
  const catalog = new Map<string, Price>([[priceId(direct),direct]])
  assert.equal(matchPrice('minimax-cn','DeepSeek-Flash',catalog),direct)
  const zen = {...direct,source:'zen' as const}
  assert.equal(matchPrice('opencode-go',zen.id,catalog.set(priceId(zen),zen)),zen)
  assert.equal(matchPrice('deepseek-official',zen.id,catalog),direct)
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

test('skip fork prefixes, deduplicate scans, page through the log and evict deleted sessions',async()=>{
  let opens=0,closed=0,revision=1
  const events = Array.from({length:258},(_,step)=>({type:'assistant/message',data:{turn:1,step,stream,message:{}},time:1000}))
  const read = historyReader({
    list:async()=>revision?[{header:{id:'a'},revision},{header:{id:'broken'},revision}]:[],
    open:async(id:string)=>{
      if(id==='broken')throw new Error('unavailable')
      opens++
      return {inheritedEventCount:1,read:async(n:number,max:number)=>({events:events.slice(n,n+max)}),close:async()=>{closed++}}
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
  assert.equal((await read()).records.length,0)
})

test('Zen parser preserves actual model IDs, discounts, paired context tiers and missing bucket prices',()=>{
  const html = (rows:string[][])=>'<table>'+rows.map(row=>'<tr>'+row.map(v=>'<td>'+v+'</td>').join('')+'</tr>').join('')+'</table>'
  const ids = html([['Model','Model ID'],[item.name,item.id]])
  const page = ids + html([['Model','Input','Output','Cached Read','Cached Write'],
    [item.name+' (≤ 200K tokens)','$1','$2','$0.5','-'],[item.name+' (&gt; 200K tokens)','<del>$3</del> $2','$4','Free','-']])
  const zen = parseZen(page)
  assert.equal(zen.find(p=>p.id===item.id)?.tiers.find(t=>t.above===200000)?.rates[0],2)
  assert.throws(()=>parseZen(page.replace('200K','20K')))
  assert.throws(()=>parseDeepSeek('<html/>'))
})

test('local selections persist separately, reject stale writers and keep last good prices on stale refresh',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'ov-usage-'))
  t.after(()=>rm(dir,{recursive:true,force:true}))
  let calls=0
  const store=new PriceStore(dir,async()=>{calls++;return 'unrecognized'})
  const start=store.snapshot.updated
  await store.init(start)
  const current=await store.view()
  const price = current.prices.find(p=>p.source==='zen')!
  const key = priceKey(base.provider,base.model)
  await store.set(key,{ref:priceId(price)},current.revision)
  await assert.rejects(store.set(key,null,current.revision))
  await store.refresh(false,start+day-1)
  assert.equal(calls,0)
  await Promise.all([store.refresh(false,start+day),store.refresh(false,start+day)])
  await store.refresh(false,start+day+1)
  assert.equal(calls,2)
  assert.equal((await store.view()).stale,true)
  assert.equal(store.snapshot.updated,start)
  const restart=new PriceStore(dir)
  await restart.init(start+day)
  const saved=await restart.view()
  assert.deepEqual(saved.choices[key],{ref:priceId(price)})
  await restart.set(key,null,saved.revision)
  assert.equal((await restart.view()).choices[key],undefined)
})
