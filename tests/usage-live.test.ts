import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setImmediate } from 'node:timers/promises'
import type { Session, SessionEvent } from '@deepseek-ai/dsh-session'
import type { SessionPersistence } from '@deepseek-ai/dsh-session-persistence'
import { apply } from '../packages/openvulcan/src/usage.ts'
import { UsageFold, historyReader, usageSync } from '../packages/usage/history.ts'
import { digest, UsageLedger } from '../packages/usage/ledger.ts'
import { LiveUsage } from '../packages/usage/live.ts'

function fixture(t: TestContext, inherited = 0) {
  const ledger = new UsageLedger()
  t.after(() => ledger.close())
  const events: SessionEvent[] = []
  const reads: number[][] = []
  const flags = {opens:0, flushes:0, durable:true, short:false, counted:false, stored:0}
  const session = {
    id:'test', inheritedEventCount:inherited,
    get seq() { return events.length },
    async readEvents(from:number, to:number) {
      reads.push([from,to])
      return events.slice(from,flags.short ? from : to)
    },
  } as unknown as Session
  const sessions = {
    get: () => session,
    async flush() { flags.flushes++; return flags.durable },
  }
  const storage = {
    persistenceId:'store',
    async stat() {
      return { header:{id:session.id}, revision:events.length, eventCount:flags.counted ? flags.stored : undefined }
    },
    async list() { return [await this.stat()] },
    async open() { flags.opens++; throw new Error('Live history must never open a disk log') },
  }
  const source = storage as unknown as SessionPersistence
  const live = new LiveUsage(() => sessions, source, ledger)
  const sync = usageSync(source, ledger, live)
  const read = historyReader(source, ledger, sync)
  const publish = (type: string, data: object, notify = true) => {
    const event = { type, data, time:1000+events.length, seq:events.length } as SessionEvent
    events.push(event)
    if (notify) live.event(session, event)
    return event
  }
  const request = (step:number, amount=10, notify=true, attempt=false) =>
    publish(attempt ? 'assistant/attempt' : 'assistant/message', {turn:1,step,message:{},
      stream:[{type:'chunk',chunk:{type:'usage',usage:{inputTokens:amount,outputTokens:2}}}]}, notify)
  const expected = (cutoff=0) => {
    const fold = new UsageFold()
    for (const event of events.slice(inherited)) fold.consume(event)
    return JSON.parse(JSON.stringify(fold.records.filter(row => row.time >= cutoff)))
  }
  const save = async () => sync(await source.list())
  return { events, live, ledger, read, reads, request, publish, expected, session, sessions, flags, save, source }
}

test('an interrupted usage scan closes the log without advancing the ledger', async t => {
  const { source, ledger } = fixture(t)
  const controller = new AbortController()
  let closes = 0
  let reads = 0
  Object.assign(source, { async open() {
    return {
      inheritedEventCount: 0,
      async read() {
        reads++
        controller.abort()
        return { events: [] }
      },
      async close() { closes++ },
    }
  } })
  const sync = usageSync(source, ledger, undefined, undefined, controller.signal)
  const batch = await source.list()
  await assert.rejects(sync(batch), { name: 'AbortError' })
  await assert.rejects(sync(batch), { name: 'AbortError' })
  assert.equal(reads, 1)
  assert.equal(closes, 1)
  assert.equal(ledger.lookup()(digest('test')), undefined)
})

test('the plugin collects with the dashboard closed and coalesces flushes while indexing', async t => {
  const home = await mkdtemp(join(tmpdir(),'ov-usage-live-'))
  const previous = process.env.DSH_HOME
  const cleanup: (() => void | Promise<void>)[] = []
  t.after(async () => {
    for (const off of cleanup.reverse()) await off()
    if (previous === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previous
    await rm(home,{recursive:true,force:true})
  })
  process.env.DSH_HOME = home
  t.mock.method(globalThis,'fetch',async () => new Response(null,{status:503}))
  const f = fixture(t)
  let onEvent!: (session:Session,event:SessionEvent) => void
  let onFlush!: (ids:string[]) => void
  const warn = t.mock.fn()
  apply({
    inject(){}, provide(){}, get: () => f.sessions, sessionPersistence:f.source, logger:{warn},
    on(name:string, fn:typeof onEvent & typeof onFlush) {
      if (name === 'session/event') onEvent = fn
      if (name === 'session-persistence/flush') onFlush = fn
    },
    effect(fn: () => () => void) { const off = fn(); if (off) cleanup.push(off) },
    connection:{fetch:{register(){}}},
  } as unknown as Parameters<typeof apply>[0])
  const db = new UsageLedger(join(home,'openvulcan','usage'), f.source.persistenceId)
  try {
    onEvent(f.session,f.request(1))
    assert.equal(db.lookup()(digest('test')),undefined)
    onFlush(['test'])
    await setImmediate()
    assert.equal(db.totals([digest('test')]).requests,1)
    onEvent(f.session,f.request(2))
    for (let i=0;i<30;i++) onFlush(['test'])
    await setImmediate()
    assert.deepEqual(db.snapshot(new Map()).blocks.get(digest('test'))?.records,f.expected())
    assert.equal(f.flags.flushes,2)
    assert.equal(f.flags.opens,0)
    assert.deepEqual(f.reads,[])
    assert.equal(warn.mock.callCount(),0)
  } finally { db.close() }
})

test('live usage commits only new settlements, ignores duplicate events and leaves the cursor stable on non-usage writes', async t => {
  const f = fixture(t)
  f.publish('request/header',{header:{config:{provider:'provider',model:'model',reasoningEffort:'high'}}})
  f.publish('step/start',{turn:1,step:1})
  const first = f.request(1)
  f.live.event(f.session, first)
  assert.equal(f.ledger.lookup()(digest('test')), undefined)
  assert.equal(await f.save(),0)
  const initial = await f.read()
  assert.deepEqual(initial.records, f.expected())
  f.publish('tool/result',{text:'private'})
  assert.equal((await f.read(initial.cursor)).cursor, initial.cursor)
  for (let i=2;i<=60;i++) {
    f.request(i)
    assert.equal(await f.save(),0)
  }
  f.request(61)
  f.request(62)
  assert.deepEqual((await f.read()).records, f.expected())
  assert.equal(f.flags.opens,0)
  assert.deepEqual(f.reads,[])
})

test('live usage fills only gaps after hot reload, skips fork prefixes and refuses truncated memory ranges', async t => {
  const f = fixture(t,1)
  f.request(0,1,false)
  for (let n=1;n<=350;n++) f.request(n,n,false)
  f.request(351)
  assert.equal(await f.save(),0)
  assert.equal(f.reads[0]?.[0],1)
  assert.equal(f.reads.at(-1)?.[1],f.events.length)
  assert(f.reads.length>1)
  const next = f.events.length
  f.request(352,1,false)
  f.request(353)
  f.flags.short=true
  assert.equal(await f.save(),1)
  f.flags.short=false
  assert.equal(await f.save(),0)
  assert.deepEqual(f.reads.at(-1),[next,f.events.length])
  assert.deepEqual((await f.read()).records, f.expected())
  assert.equal(f.flags.opens,0)
})

test('live retries and corrected settlements across flushes agree with replay, including manual cleanup', async t => {
  const f = fixture(t)
  f.request(1)
  f.request(2,11,true,true)
  assert.equal(await f.save(),0)
  f.request(2,15)
  assert.equal(await f.save(),0)
  f.publish('llm/retry-started',{turn:1,step:2})
  f.request(2,20)
  assert.equal(await f.save(),0)
  assert.deepEqual((await f.read()).records, f.expected())
  const cutoff=1002
  f.ledger.clear((await f.read()).cursor,cutoff)
  f.request(3,15,true,true)
  assert.equal(await f.save(),0)
  f.request(3,16)
  assert.equal(await f.save(),0)
  assert.deepEqual((await f.read()).records, f.expected(cutoff))
  assert.equal(f.flags.opens,0)
})

test('live indexing rejects races and durability failures and never publishes the same delta twice', async t => {
  const f=fixture(t)
  f.request(1)
  f.flags.durable=false
  assert.equal(await f.save(),1)
  assert.equal(f.ledger.lookup()(digest('test')),undefined)
  f.flags.durable=true
  assert.equal(await f.save(),0)
  const flush=f.sessions.flush
  f.request(2)
  f.sessions.flush=async()=>{f.request(3);return true}
  assert.equal(await f.save(),1)
  assert.equal(f.ledger.totals([digest('test')]).requests,1)
  f.sessions.flush=flush
  assert.deepEqual(await Promise.all([f.save(),f.save()]),[0,0])
  assert.deepEqual((await f.read()).records, f.expected())
  f.request(4)
  f.flags.counted=true
  assert.equal(await f.save(),1)
  f.flags.stored=f.events.length
  f.flags.durable=false
  assert.equal(await f.save(),0)
  assert.deepEqual((await f.read()).records, f.expected())
  assert.equal(f.flags.opens,0)
})
