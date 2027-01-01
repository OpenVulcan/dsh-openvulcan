import { designReaders } from '../packages/media/design-input.ts'
import builtin from '../packages/model-catalog/builtin.json' with {type:'json'}
import { stepSpeechUnits } from '../packages/media/stepfun.ts'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { Context } from '@deepseek-ai/cordis'
import { PortraitOutput } from '../packages/media/access.ts'
import { meter, measurements } from '../packages/media/meter.ts'
import { mediaRecorder } from '../packages/usage/media.ts'
import { mediaEstimate, indexMedia, type MediaDetail } from '../packages/usage/media-price.ts'
import { UsageLedger } from '../packages/usage/ledger.ts'
import { createRater, add, empty } from '../packages/usage/report.ts'
import { packPage, receivePages } from '../packages/usage/wire.ts'
import { PriceStore, snapshotOf } from '../packages/usage/store.ts'
import { indexPrices, matchPrice } from '../packages/usage/prices.ts'
import type { SignedPrices, SignedMedia, MediaAmounts } from '../packages/model-catalog/pricing.ts'
import signed from '../packages/usage/prices.json' with { type:'json' }
import companion from '../packages/usage/media-prices.json' with { type:'json' }

const snapshot = new PriceStore('.').snapshot
const media = indexMedia(snapshot.media)
const pricing = { ...snapshot, choices:{}, revision:'', stale:false }
const text = indexPrices(snapshot.prices)
const price = (model:string) => matchPrice('openrouter',model,text)
const check = (model:string, detail: Partial<MediaDetail>, time=Date.now()) =>
  mediaEstimate(media,model,{service:'openai',action:'image_gen',status:'completed',amounts:{},...detail},time)

test('provider revisions distinguish historical rates, verified aliases and unpriced old models',()=>{
  for (const [alias,id] of [
    ['qwen/qwen3.8-max-0902','qwen3.8-max'],['qwen/qwen3.5-plus-20260420','qwen3.5-plus'],
    ['openai/gpt-4o-2024-08-06','gpt-4o'],['openai/gpt-4o-2024-11-20','gpt-4o'],
    ['openai/gpt-4o-mini-2024-07-18','gpt-4o-mini'],['tencent/hy4.1-flash','hy4-flash'],
  ] as const) {
    assert.ok(price(id),id)
    assert.equal(price(alias),price(id),alias)
  }
  const legacy = price('openai/gpt-4o-2024-05-13')
  assert.ok(legacy && 'offers' in legacy)
  assert.deepEqual(legacy.offers.find(o=>o.mode==='standard')?.tiers[0]?.rates,[5,15,null,null])
  for (const [alias,current,historical] of [['tencent/hy4-flash','hy4-flash','hy4-flash-20261116'],
    ['deepseek/deepseek-v4.1-flash-1017','deepseek-v4.1-flash','deepseek-v4.1-flash-1017']] as const) {
    assert.ok(price(historical))
    assert.equal(price(alias),price(historical))
    assert.notEqual(price(alias),price(current))
  }
  for (const key of ['deepseek/deepseek-v4.1-flash-1101',
    'qwen/qwen3.8-max-1209','openai/gpt-4o-2024-05-13:batch','openai/gpt-4o-2024-07-01']) assert.equal(price(key),undefined,key)
})

test('media companion requires a valid signature. Token, physical and timed prices stay separate',()=>{
  assert.throws(()=>snapshotOf(signed as SignedPrices,{...companion,updated:1} as SignedMedia))
  assert.equal(check('image-01',{service:'minimax-cn',amounts:{images:2}}).cost,.05)
  assert.equal(check('image-01',{service:'minimax',amounts:{images:2}}).cost,.007)
  assert.equal(check('image-01',{billing:'plan',amounts:{images:2}}).cost,undefined)
  assert.equal(check('stepaudio-3-asr-max',{service:'stepfun-cn',amounts:{audioSeconds:360}}).cost,.75)
  assert.equal(check('whisper-1',{amounts:{audioSeconds:30}}).cost,.003)
  assert.equal(check('tavily/search',{service:'tavily',amounts:{credits:2}}).cost,.016)
  assert.equal(check('speech-2.6-hd',{service:'minimax-cn',amounts:{characters:10000}}).cost,3.5)
  assert.equal(check('doubao-seedance-2-5-260628',{resolution:'720p',videoInput:true,amounts:{videoTokens:1000000}}).cost,42)
  assert.equal(check('wan3.0-video',{amounts:{seconds:10}}).cost,undefined)
  assert.equal(check('wan3.0-video',{resolution:'720p',amounts:{seconds:10}}).cost,6)
  assert.equal(check('fish-audio/transcribe-2-pro',{amounts:{hours:1}},Date.parse('2026-12-31T23:59:59Z')).cost,.06)
  assert.equal(check('fish-audio/transcribe-2-pro',{amounts:{hours:1}},Date.parse('2027-01-01T00:00:00Z')).cost,.16)
})

test('mixed image input subtracts each cache bucket once and rejects missing or contradictory splits',()=>{
  const usage = {input_tokens:110,output_tokens:20,total_tokens:130,
    input_tokens_details:{text_tokens:10,image_tokens:100,cached_tokens:9,cached_tokens_details:{text_tokens:4,image_tokens:5}}}
  const cost = (u:unknown)=>check('gpt-image-2.6-sunburst',measurements({usage:u},'image_gen')).cost
  assert.equal(cost(usage),(6*5+95*8+4*1.25+5*2+20*30)/1e6)
  assert.equal(cost({...usage,input_tokens_details:{...usage.input_tokens_details,cached_tokens_details:undefined}}),undefined)
  assert.equal(cost({...usage,total_tokens:123}),undefined)
  assert.equal(cost({...usage,cached_tokens:0}),undefined)
  assert.equal(cost({...usage,input_tokens_details:{...usage.input_tokens_details,cached_tokens:undefined}}),undefined)
  assert.equal(cost({...usage,output_tokens:1e13,total_tokens:1e13+110}),undefined)
  assert.equal(cost({...usage,output_tokens_details:{image_tokens:18,text_tokens:2}}),undefined)
  assert.equal(cost(null),undefined)
})

test('resumed jobs, polling and downloads keep one physical charge across pages, including cleanup',async t=>{
  const ledger = new UsageLedger()
  t.after(()=>ledger.close())
  const record = mediaRecorder(ledger,()=>assert.fail())
  const ctx = {get:()=>record} as unknown as Context
  const request = ()=>meter(ctx,'minimax-cn','account-id','MiniMax-Hailuo-2.3','video_gen')
  const task = 'sensitive-task'
  request()({prompt:'sensitive-input'},{task,status:'submitted',resolution:'768p',amounts:{seconds:6,clips:1}})
  const all = ()=>[...ledger.snapshot(new Map()).blocks.values()]
  assert.equal(all().length,1)
  const rate = createRater(pricing,undefined,7)
  assert.equal(rate(all().map(b=>b.records)).rows[0]?.cost,undefined)
  request()({url:'sensitive-url'},{resume:true,task})
  const first = all()[0]!.token
  request()(undefined,{resume:true,task})
  assert.equal(all()[0]!.token,first)
  const page = packPage({cursor:'abc',blocks:all(),failed:0})
  assert.doesNotMatch(JSON.stringify(page),/sensitive/)
  const records = (await receivePages(JSON.parse(JSON.stringify(page)),async()=>assert.fail()))()
  const {rows,routes,allRoutes} = rate(records.values())
  assert.equal(rows.length,1)
  assert.equal(routes.length,0)
  assert.equal(allRoutes.length,1)
  assert.equal(rows[0]?.cost,2/7)
  const sum = empty()
  add(sum,rows[0]!)
  assert.equal(sum.requests,1)
  assert.equal(sum.total,0)
  assert.equal(sum.unknown,0)
  ledger.clear(ledger.snapshot(new Map()).cursor,Date.now()+1)
  request()(undefined,{resume:true,task})
  assert.equal(all()[0]!.records.length,0)
  assert.doesNotThrow(()=>meter({} as Context,'x','y','z','vision')())
})

test('speech units, token-only DashScope responses and account plans retain the correct billing basis',()=>{
  assert.equal(stepSpeechUnits('stepaudio-3-tts','Hi中あ!').characters,8.5)
  assert.equal(stepSpeechUnits('stepaudio-2.5-tts','Hi中').characters,2)
  assert.equal(stepSpeechUnits('stepaudio-2.5-tts','2').characters,undefined)
  const raw = { usage:{input_tokens:100,output_tokens:40,total_tokens:140,duration:1.5} }
  const asr = 'qwen-audio-3.1-asr-flash'
  const detail = measurements(raw,'transcribe',{},asr)
  assert.equal(detail.amounts.audioSeconds,1.5)
  assert.ok(Math.abs(check(asr,detail).cost! - (100*.8+40*2.7)/1e6) < 1e-12)
  const speech = 'qwen-audio-3.1-tts-flash'
  assert.ok(Math.abs(check(speech,measurements(raw,'speech',{},speech)).cost! - (100*1.5+40*12)/1e6) < 1e-12)
  const ledger = new UsageLedger()
  try {
    const ctx = { get:()=>mediaRecorder(ledger,()=>assert.fail()) } as unknown as Context
    meter(ctx,'qwen-token-plan-cn','account',asr,'transcribe')(raw)
    const [block] = ledger.snapshot(new Map()).blocks.values()
    const [row] = createRater(pricing,undefined)([block!.records]).rows
    assert.equal(row!.total,140)
    assert.equal(row!.media?.billing,'plan')
    assert.equal(row!.cost,undefined)
  } finally { ledger.close() }
})

test('each signed media rule can be selected unambiguously with all required meters',()=>{
  for (const price of snapshot.media ?? []) for (const rule of price.rules) {
    const c = rule.when ?? {}
    const amounts: MediaAmounts = Object.fromEntries(Object.keys(rule.rates).map(key=>[key,100]))
    if (c.duration !== undefined) amounts.seconds = c.duration
    if (c.minInput !== undefined || c.maxInput !== undefined) {
      if (rule.rates.input !== undefined) amounts.input = (c.minInput ?? 0)+1
      else {
        amounts.textIn = (c.minInput ?? 0)+1
        amounts.input = amounts.textIn+(amounts.imageIn??0)+(amounts.audioIn??0)+(amounts.videoIn??0)
        amounts.read = (amounts.textRead??0)+(amounts.imageRead??0)+(amounts.audioRead??0)+(amounts.videoRead??0)
      }
    }
    const { rule:matched, cost } = check(price.id,{
      action:c.action ?? 'image_gen', service:rule.services?.[0] ?? 'openrouter', mode:c.mode, resolution:c.resolution,
      reference:c.reference, videoInput:c.videoInput, layers:c.layers,
      pixels:(c.minPixels ?? 0)+1, amounts,
    },rule.from ?? (rule.until ? rule.until-1 : snapshot.updated))
    assert.equal(matched,rule,price.id)
    assert.ok(Number.isFinite(cost),price.id)
  }
})

test('cache hits without a price keep their tokens but never produce a partial total',()=>{
  const q = 'qwen-audio-3.1-understanding'
  const detail = measurements({usage:{input_tokens:100,output_tokens:10,total_tokens:110,
    input_tokens_details:{cached_tokens:90}}},'audio_read',{},q)
  assert.deepEqual(detail.amounts,{input:10,read:90,output:10})
  assert.equal(check(q,detail).cost,undefined)
  assert.equal(check(q,{amounts:{input:100,read:0,output:10}}).cost !== undefined,true)
  assert.equal(check('whisper-1',{amounts:{audioSeconds:30,read:90}}).cost,.003)
  const mixed = {input:1,imageIn:1,textIn:0,imageOut:1,read:5,imageRead:2,textRead:0}
  assert.equal(check('gpt-image-2.6-sunburst',{amounts:mixed}).cost,undefined)
  assert.equal(check('gpt-image-2.6-sunburst',{amounts:{...mixed,read:2,audioIn:3}}).cost,undefined)
})

test('resume uses the original subscription, request dimensions and time in both directions',async t=>{
  const ledger = new UsageLedger()
  t.after(()=>ledger.close())
  const record = mediaRecorder(ledger,()=>assert.fail())
  const ctx = {get:()=>record} as unknown as Context
  for (const billing of ['plan','api'] as const) {
    const capture = ()=>meter(ctx,'minimax-cn','account','MiniMax-Hailuo-2.3','video_gen')
    capture()(undefined,{task:billing,billing,status:'submitted',resolution:'768p',amounts:{seconds:6,clips:1}})
    capture()(undefined,{task:billing,billing:billing==='api'?'plan':'api',resume:true,resolution:'1080p'})
  }
  const page = packPage({cursor:'abc',blocks:[...ledger.snapshot(new Map()).blocks.values()],failed:0})
  const data = (await receivePages(JSON.parse(JSON.stringify(page)),async()=>assert.fail()))()
  const {rows} = createRater(pricing,undefined,7)(data.values())
  assert.equal(rows.length,2)
  assert.equal(rows.find(row=>row.media?.billing==='api')?.cost,2/7)
  assert.ok(rows.some(row=>row.media?.billing==='plan' && row.cost===undefined))
  assert.ok(rows.every(row=>row.media?.resolution==='768p'))
})

test('direct free GLM pricing cannot leak to other routes through aliases or saved matches',()=>{
  for (const provider of ['zai','zai-coding-cn','openrouter','custom']) for (const saved of [false,true]) {
    const model = 'z-ai/glm-4.7-flash'
    const choices = saved ? {[JSON.stringify([provider,model])]:{ref:'official:glm-4.7-flash'}} : {}
    const {rows} = createRater({...pricing,choices},undefined)([[{provider,model,time:Date.now(),
      input:100,output:50,read:0,write:0,total:150,attempt:false}]])
    assert.equal(!!rows[0]?.rule,provider==='zai',provider)
    assert.equal(rows[0]?.cost,provider==='zai'?0:undefined,provider)
    assert.equal(rows.reduce(add,empty()).unknown,provider==='zai'?0:1)
  }
})

test('the live OpenDesign reader inventory has an explicit signed decision for each operation',()=>{
  const readers = designReaders(JSON.parse(builtin.documents['open-design']))
  assert.ok(readers.some(r=>r.action==='video_read') && readers.some(r=>r.action==='audio_read'))
  for (const {id,action} of readers) {
    const entry = media.get(id)
    assert.ok(entry,id)
    const pending = entry.pending?.some(a=>a===action)
    assert.equal(entry.rules.some(r=>r.when?.action===action),!pending,id+' '+action)
    const amounts = {input:90,read:0,output:10}
    assert.equal(check(id,{action:'image_gen',amounts}).cost,undefined)
    if (pending) assert.equal(check(id,{action,amounts}).missing,'pending')
  }
  const cost = (input:number,read:number) => check('muse-ember-1.0',{action:'audio_read',amounts:{input,read,output:100}}).cost
  assert.ok(cost(200000,1)! > 2 * cost(199999,1)!)
  assert.equal(check('seed-2.1-lite',{action:'video_read',amounts:{input:100,output:10}}).cost,undefined)
})

test('a failed download can add its missing pixel count once, without changing the paid job',async t=>{
  const ledger = new UsageLedger()
  t.after(()=>ledger.close())
  const record = mediaRecorder(ledger,()=>assert.fail())
  const ctx = {get:()=>record} as unknown as Context
  const job = (time:number)=>meter(ctx,'open-design','account','seedream-5.5','image_gen',time)
  const task = 'download'
  const report = ()=>createRater(pricing,undefined,7)([...ledger.snapshot(new Map()).blocks.values()].map(b=>b.records)).rows
  job(1000)(undefined,{task,status:'submitted',amounts:{images:1,inputImages:1}})
  job(1001)(undefined,{task,status:'completed'})
  assert.equal(report()[0]?.cost,undefined)
  job(2000)(undefined,{task,resume:true,pixels:1024*1024,amounts:{images:2}})
  job(3000)(undefined,{task,resume:true,pixels:2048*2048})
  const rows = report()
  assert.equal(rows.length,1)
  assert.equal(rows[0]?.time,1000)
  assert.equal(rows[0]?.media?.pixels,1024*1024)
  assert.equal(rows[0]?.cost,.18/7)
})

test('Bot portrait usage keeps media pricing and owner identity through polling and wire transfer', async t => {
  const ledger = new UsageLedger()
  t.after(() => ledger.close())
  const record = mediaRecorder(ledger, () => assert.fail())
  const ctx = { get: () => record } as unknown as Context
  for (const kind of ['botMain', 'botAgent', undefined] as const) {
    const output = kind && new PortraitOutput(new AbortController().signal, kind)
    const begin = () => meter(ctx, 'openai', 'alias', 'gpt-image-2.6-sunburst', 'image_gen', undefined, output)
    const task = 'fixture-' + kind
    begin()(undefined, { task, status: 'submitted', amounts: {images: 1} })
    meter(ctx, 'openai', 'alias', 'gpt-image-2.6-sunburst', 'image_gen')({
      usage: {input_tokens: 2, input_tokens_details: {text_tokens: 2, image_tokens: 0}, output_tokens: 5, total_tokens: 7},
    }, { task, resume: true, pixels: 1024 ** 2 })
  }
  const page = packPage({ cursor: 'abc', blocks: [...ledger.snapshot(new Map()).blocks.values()], failed: 0 })
  const data = (await receivePages(JSON.parse(JSON.stringify(page)), async () => assert.fail()))()
  const { rows } = createRater(pricing, undefined, 7)(data.values())
  assert.equal(rows.length, 3)
  assert(rows.every(row => row.media?.amounts.images === 1 && row.total === 7 && row.cost))
  const portraits = rows.filter(row => row.source === 'collaboration')
  assert.deepEqual(portraits.map(r => r.botKind).sort(), ['botAgent', 'botMain'])
  assert.equal(new Set(portraits.map(r => r.botRef)).size, 2)
  assert(portraits.every(r => r.botRef && !r.botRef.includes('fixture')))
  assert(rows.some(row => row.source === 'media' && !row.botKind && !row.botRef))
})
