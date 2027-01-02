import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { Context } from '@deepseek-ai/cordis'
import type { SessionId } from '@deepseek-ai/dsh-session'
import { ArchiveManager } from '../packages/archive/manager.ts'
import { trackWriters } from '../packages/archive/writers.ts'
import { installDeletionBridge } from '../packages/archive/session-deletion.ts'
import { UsageLedger, HistoryChanged, digest } from '../packages/usage/ledger.ts'
import { historyReader } from '../packages/usage/history.ts'

function fixture(t: TestContext, directory?: string, release?: ReturnType<typeof trackWriters>['release']) {
  const ledger = new UsageLedger(directory, 'store')
  t.after(()=>ledger.close())
  const archived = new Set(['one','two'])
  const saved = new Map<string,{header:{id:string; origin?: string; parentSession?:string}; revision:number}>()
  const add = (id:string,origin?:string,parentSession?:string) => saved.set(id,{header:{id,origin,parentSession},revision:1})
  add('one')
  add('two')
  add('side','side','one')
  add('child','subagent','side')
  add('branch','rewind','one')
  const deletions: string[] = []
  const flags = {activity:'', unreadable:'', unsupported:false, partial:false, late:'', locked:0}
  const ctx = {
    workspaceRegistry: {
      get archivedSessionIds() { return [...archived] },
      resolveBySession() { return {id:'project',title:'test-project'} },
      async unarchiveSession(id:string) { archived.delete(id) },
      async deleteSession(id:string) {
        deletions.push(id)
        assert.throws(()=>manager.beforeRestore(id as SessionId),{issue:'busy'})
        const members = id === 'one' ? ['child','side',id] : [id]
        await Promise.resolve()
        if (flags.late === 'extra') { add('late','side',id); members.unshift('late') }
        if (flags.late === 'missing') members.shift()
        if (flags.late === 'revision') saved.get('child')!.revision++
        const locks = []
        try {
          for (const key of members.toReversed()) locks.push(await ctx.sessionPersistence.reserveDeletion(key as SessionId))
          for (const lock of locks.reverse()) {
            await lock.delete()
            if (flags.partial) throw new Error('lock failed')
          }
          return members
        } finally { for (const lock of locks) await lock.release() }
      },
    },
    get() { return undefined },
    waterfall: async (_:unknown, {sessionId}:{sessionId:string})=>sessionId===flags.activity ? ['active'] : [],
    sessionPersistence:{
      persistenceId:'store',
      async reserveDeletion(id:string) {
        flags.locked++
        return {
          async delete() { saved.delete(id); archived.delete(id) },
          async release() { flags.locked-- },
        }
      },
      capabilities:()=>({delete:!flags.unsupported}),
      list:async()=>[...saved.values()],
      stat:async(id:string)=>saved.get(id),
      open:async(id:string)=>{
        if (id===flags.unreadable) throw new Error('cannot read')
        const events = [
          {type:'session/title',data:{title:'private-title-'+id}},
          ...[25,50,75].map((time,step)=>({type:'assistant/message',time,
            data:{turn:1,step,stream:[],message:{content:'private-message',source:{provider:'demo',model:'m'}},
              usage:{inputTokens:12,outputTokens:3}}})),
        ]
        return { inheritedEventCount:0, read:async(offset:number,limit:number)=>({events:events.slice(offset,offset+limit)}),
          close:async()=>{} }
      },
    },
  } as unknown as Context
  const manager = new ArchiveManager(ctx,()=>ledger,release)
  const preview = async (ids=['one'])=>{
    const plan = await manager.run('preview',ids)
    assert('ticket' in plan)
    return plan
  }
  return {ctx,manager,archived,saved,flags,deletions,preview,add,ledger}
}

test('unloading archives during inspection stops before opening a ledger or deleting a session', async t => {
  const { ctx, ledger, deletions } = fixture(t)
  let opens = 0
  const manager = new ArchiveManager(ctx, () => { opens++; return ledger })
  const preview = manager.run('preview', ['one'])
  manager.dispose()
  await assert.rejects(preview, { issue: 'changed' })
  assert.equal(opens, 0)

  const active = new ArchiveManager(ctx, () => ledger)
  const plan = await active.run('preview', ['one'])
  assert('ticket' in plan)
  const pending = active.run('delete', null, plan.ticket)
  active.dispose()
  assert.deepEqual(await pending, { completed: [], issue: 'changed' })
  assert.deepEqual(deletions, [])
  await assert.rejects(active.run('restore', ['one']), { issue: 'changed' })
})

test('archive counts fixed targets and refuses new bindings or unavailable schedules', async t => {
  const {ctx,preview,manager,deletions} = fixture(t)
  const target = {kind:'session',sessionId:'branch'}
  const schedule = {catalog: async()=>[
    {id:'child',target:{kind:'session',sessionId:'child'}},
    {id:'shared',target,involvedSessionIds:['one']},
    {id:'fresh',target:{kind:'new'}},
  ]}
  Object.assign(ctx,{get:(name:string)=>name==='schedule'?schedule:undefined})
  const plan = await preview()
  assert.equal(plan.schedules,1)
  target.sessionId='one'
  assert.deepEqual(await manager.run('delete',null,plan.ticket),{completed:[],issue:'changed'})
  assert.deepEqual(deletions,[])
  schedule.catalog=async()=>{throw Error('offline')}
  await assert.rejects(preview(),{issue:'scheduleUnavailable'})
})

test('native deletion owns notifications even with a read-only backend', () => {
  for (const canDeleteSessions of [true,false]) installDeletionBridge({
    workspaceRegistry:{canDeleteSessions},on:()=>assert.fail('duplicate listener'),
  } as unknown as Context)
})

test('legacy partial deletion retries without removing surviving or retargeted tasks', async () => {
  const removed:string[]=[]
  const messages:string[]=[]
  let attempts=0
  const moved={kind:'session',sessionId:'child'}
  const entries=new Map([
    ['fixed',{record:{id:'fixed'},target:{kind:'session',sessionId:'child'}}],
    ['survivor',{record:{id:'survivor'},target:{kind:'session',sessionId:'one'}}],
    ['moved',{record:{id:'moved'},target:moved}],
  ])
  const schedule={
    serialize:async(work:()=>Promise<void>)=>work(),
    getDomain:async()=>({table:()=>entries}),
    emitChanged:()=>{},
    async removeRows(ids:string[]) {
      if (!attempts++) { moved.sessionId='one'; throw Error('temporary') }
      removed.push(...ids)
    },
  }
  const handlers=new Map<string,(body:{sessionIds:string[]})=>Promise<void>>()
  installDeletionBridge({
    workspaceRegistry:{},get:(name:string)=>name==='schedule'?schedule:undefined,
    sessionPersistence:{stat:async()=>undefined},fiber:{signal:new AbortController().signal},logger:{warn:()=>{}},
    on:handlers.set.bind(handlers),emit:(_:unknown,id:string)=>messages.push(id),
  } as unknown as Context)
  assert.deepEqual([...handlers.keys()],['workspace/session-deleted'])
  await handlers.get('workspace/session-deleted')!({sessionIds:['child','child']})
  assert.deepEqual(messages,['child'])
  assert.deepEqual(removed,['fixed'])
  assert.equal(attempts,2)
})

test('archive skips unowned writers, deletes other roots and preserves usage for both', async t => {
  const { ctx, manager, preview, saved, archived, ledger, deletions } = fixture(t)
  const live = { header: saved.get('one')!.header }
  Object.assign(ctx, { get: (name: string) => name === 'sessions'
    ? { list: () => [live], get: (id: string) => id === 'one' ? live : undefined } : undefined })
  const plan = await preview(['one','two'])
  assert.deepEqual(await manager.run('delete', null, plan.ticket), { completed: ['two'], issue: 'unreleased' })
  assert.deepEqual(deletions, ['two'])
  assert.deepEqual([...archived], ['one'])
  assert(saved.has('one') && saved.has('child') && !saved.has('two'))
  assert(plan.tokens > 0)
  assert.equal(ledger.totals(['one','two','child','side'].map(digest)).tokens, plan.tokens)
})

test('a storage lock conflict skips only its own group and preserves its usage', async t => {
  const { ctx, manager, preview, ledger, saved } = fixture(t)
  const reserve = ctx.sessionPersistence.reserveDeletion!.bind(ctx.sessionPersistence)
  ctx.sessionPersistence.reserveDeletion = async id => {
    if (id === 'one') throw Object.assign(new Error('contended'), {name:'SessionAlreadyOwnedError'})
    return reserve(id)
  }
  const plan = await preview(['one','two'])
  assert.deepEqual(await manager.run('delete', null, plan.ticket), { completed: ['two'], issue: 'locked' })
  assert(saved.has('one') && saved.has('child') && !saved.has('two'))
  assert.equal(ledger.totals(['one','two','child','side'].map(digest)).tokens, plan.tokens)
})

test('archive releases only idle writers owned by the controller, once, and restores the registry', async () => {
  const id = 'session' as SessionId
  const owner = {} as Context['fiber']
  const session = {}
  const agent = { session, status: 'idle' }
  let current: typeof agent | undefined = agent, released = 0
  const create = async () => ({ agent, async dispose() { released++; current = undefined } })
  const registry = { ctx: { fiber: {} }, create, resume: create, get: () => current }
  const writers = trackWriters(registry as unknown as Context['agents'], owner)
  await registry.create()
  assert(!await writers.release(id, session))
  registry.ctx.fiber = owner
  await registry.resume()
  current = { ...agent }
  assert(!await writers.release(id, session))
  current = agent
  agent.status = 'running'
  assert(!await writers.release(id, session))
  agent.status = 'idle'
  assert(!await writers.release(id, {}))
  assert(await writers.release(id, session))
  assert(!await writers.release(id, session))
  assert.equal(released, 1)
  writers.close()
  assert.equal(registry.create, create)
  assert.equal(registry.resume, create)
})

test('archive releases a pre-existing controller lifecycle only after confirmation, keeping usage', async t => {
  const { ctx, ledger, saved, deletions, manager } = fixture(t, undefined, (id, session) => writers.release(id, session))
  const controller = new Context()
  t.after(() => controller.fiber.dispose())
  const session = { header: saved.get('two')!.header }
  let current: {session: typeof session; status: string} | undefined = {session, status: 'idle'}
  const closed: string[] = []
  controller.effect(() => () => { closed.push('other') }, 'agentLoop.lifecycle(two-extra)')
  controller.effect(() => () => { closed.push('scope') }, 'agentLoop.scope(two)')
  controller.effect(function* () {
    yield async () => {
      await Promise.resolve()
      closed.push('two')
      current = undefined
    }
  }, 'agentLoop.lifecycle(two)')
  const registry = Object.freeze({ get: () => current }) as unknown as Context['agents']
  const writers = trackWriters(registry, controller.fiber)
  t.after(writers.close)
  Object.assign(ctx, { get: (name: string) => name === 'sessions'
    ? { list: () => current ? [session] : [], get: (id: string) => id === 'two' ? current?.session : undefined } : undefined })
  const plan = await manager.run('preview', ['two'])
  assert('ticket' in plan)
  assert.deepEqual(closed, [])
  assert.deepEqual(await manager.run('delete', null, plan.ticket), { completed: ['two'] })
  assert.deepEqual(closed, ['two'])
  assert.deepEqual(deletions, ['two'])
  assert.equal(ledger.totals([digest('two')]).tokens, plan.tokens)
})

test('archive refuses ambiguous, active, replaced or still-attached controller writers', async t => {
  const controller = new Context()
  t.after(() => controller.fiber.dispose())
  const id = 'one' as SessionId
  const session = {}
  const agent = { session, status: 'running' }
  const registry = { get: () => agent } as unknown as Context['agents']
  const writers = trackWriters(registry, controller.fiber)
  t.after(writers.close)
  let released = 0
  const label = `agentLoop.lifecycle(${id})`
  controller.effect(() => () => { released++ }, label)
  assert(!await writers.release(id, session))
  agent.status = 'idle'
  assert(!await writers.release(id, {}))
  const duplicate = controller.effect(() => () => {}, label)
  assert(!await writers.release(id, session))
  assert.equal(released, 0)
  await duplicate()
  assert(!await writers.release(id, session))
  assert.equal(released, 1)
})

test('archive verifies all actual reservations before the first deletion',async t=>{
  for (const late of ['extra','missing','revision']) {
    const {ctx, manager, preview, flags, saved} = fixture(t)
    const original = ctx.sessionPersistence.reserveDeletion
    const plan = await preview()
    flags.late = late
    const result = await manager.run('delete',null,plan.ticket)
    assert('issue' in result && result.issue)
    assert.deepEqual(result.completed,[])
    assert.equal(flags.locked,0)
    assert.equal(ctx.sessionPersistence.reserveDeletion, original)
    assert(saved.has('one') && saved.has('child') && saved.has('side'))
    if (late==='extra') assert(saved.has('late'))
  }
})

test('archive batches restore selected sessions and refuse non-archived or unverified deletions',async t=>{
  const {manager,archived,flags,deletions,preview} = fixture(t)
  const result = await manager.list()
  assert(result.rows.some(row=>row.title==='private-title-one' && row.projectId==='project'))
  await assert.rejects(preview(['branch']),{issue:'changed'})
  await assert.rejects(preview(['one','one']),{issue:'changed'})
  flags.unsupported = true
  assert.equal((await manager.list()).canDelete,false)
  await assert.rejects(preview(),{issue:'unsupported'})
  flags.unsupported = false
  flags.activity = 'child'
  await assert.rejects(preview(),{issue:'busy'})
  flags.activity = ''
  flags.unreadable = 'side'
  await assert.rejects(preview(),{issue:'saveFailed'})
  assert.deepEqual(await manager.run('restore',['one','two']),{completed:['one','two']})
  assert.equal(archived.size,0)
  assert.deepEqual(deletions,[])
})

test('archive preview binds the current subtree, archive state, activity and log versions',async t=>{
  const {manager,archived,flags,deletions,preview,saved,add} = fixture(t)
  const first = await preview()
  assert.deepEqual(new Set(first.related.map(row=>row.id)),new Set(['side','child']))
  assert.equal(first.tokens,135)
  const remove = (ticket:string)=>manager.run('delete',undefined,ticket)
  archived.delete('one')
  await assert.rejects(remove(first.ticket),{issue:'changed'})
  archived.add('one')
  const second = await preview()
  saved.get('child')!.revision++
  assert.deepEqual(await remove(second.ticket),{completed:[],issue:'changed'})
  await assert.rejects(remove(second.ticket),{issue:'changed'})
  const third = await preview()
  flags.activity = 'one'
  assert.deepEqual(await remove(third.ticket),{completed:[],issue:'busy'})
  flags.activity = ''
  archived.add('side')
  const withArchivedSide = await preview()
  archived.delete('side')
  await assert.rejects(remove(withArchivedSide.ticket),{issue:'changed'})
  const fourth = await preview()
  add('late','side','one')
  assert.deepEqual(await remove(fourth.ticket),{completed:[],issue:'changed'})
  assert.deepEqual(deletions,[])
  manager.beforeRestore('one' as SessionId)
})

test('partial host deletion reports removed descendants and leaves the rest for review',async t=>{
  const {manager,flags,deletions,preview,ledger} = fixture(t)
  const plan = await preview(['one','two'])
  flags.partial = true
  assert.deepEqual(await manager.run('delete',undefined,plan.ticket),{completed:['child'],issue:'failed'})
  assert.deepEqual(deletions,['one'])
  assert.equal(ledger.totals([digest('child')]).tokens,45)
})

test('archive saves usage without the usage UI, strips content, and respects manual cutoff on reimport',async t=>{
  const dir = await mkdtemp(join(tmpdir(),'ov-archive-'))
  try {
    await t.test('delete, reload, clean and rescan',async inner=>{
      const {ctx,manager,preview,saved,archived} = fixture(inner,dir)
      archived.add('side')
      const plan = await preview(['side','one'])
      assert.equal(plan.related.length,1)
      assert.deepEqual(await manager.run('delete',undefined,plan.ticket),{completed:['child','side','one']})
      assert(saved.has('branch'))
      const other = new UsageLedger(dir,'store')
      try {
        const read = historyReader(ctx.sessionPersistence,other)
        const all = await read()
        assert.equal(all.records.length,15)
        other.clear(all.cursor,50)
        assert.throws(()=>other.clear(all.cursor,60),HistoryChanged)
        saved.get('branch')!.revision++
      } finally { other.close() }
      const restarted = new UsageLedger(dir,'store')
      try {
        const rows = (await historyReader(ctx.sessionPersistence,restarted)()).records
        assert.equal(rows.length,10)
        assert.equal(rows.filter(row=>row.time===50).length,5)
        assert(rows.every(row=>row.time>=50))
      } finally { restarted.close() }
    })
    for (const file of await readdir(dir)) {
      const bytes = await readFile(join(dir,file))
      assert(!bytes.includes('private-') && !bytes.includes('test-project'))
    }
  } finally { await rm(dir,{recursive:true,force:true}) }
})

test('concurrent usage writers deduplicate the same revision and roll back stale batches',t=>{
  const {ledger} = fixture(t)
  const one = {key:'one',revision:'a',records:[]}
  ledger.replace([one])
  const first = ledger.snapshot(new Map())
  ledger.replace([one])
  assert.equal(ledger.snapshot(new Map()).cursor,first.cursor)
  assert.throws(()=>ledger.replace([{...one,key:'two'}, {...one,revision:'b'}]),HistoryChanged)
  assert.equal(ledger.lookup()('two'),undefined)
  assert.equal(ledger.lookup()('one')?.revision,'a')
})
