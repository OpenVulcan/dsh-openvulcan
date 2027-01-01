import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { State } from '../packages/collaboration/assistant/core/state.ts'
import { CoBotSchedules } from '../packages/collaboration/assistant/core/cobot-schedule.ts'
import { CrewStore } from '../packages/collaboration/assistant/core/cobot-crew-store.ts'
import { crewAutomations } from '../packages/collaboration/assistant/core/crew-automations.ts'
import { pendingAutomationUpdates, queueAutomationUpdate } from '../packages/collaboration/assistant/core/automation-updates.ts'

const timing = { kind: 'every', every_seconds: 1800 }
function fixture(t) {
  const path = mkdtempSync(join(tmpdir(), 'ov-bot-schedule-'))
  const rows = new Map()
  let n = 0
  const scheduler = {
    async create({ target, title, prompt, timing }) {
      const id = 'schedule-' + ++n
      const row = { id, target, title, prompt, kind: timing.kind, everySeconds: timing.every_seconds,
        status: 'active', updatedAt: String(n) }
      rows.set(id, row)
      return row
    },
    async view({id}) { return rows.get(id) ?? { code:'schedule_not_found' } },
    async edit({ id, expectedUpdatedAt, action, patch }) {
      const row = rows.get(id)
      if (!row || row.updatedAt !== expectedUpdatedAt) return { code:'schedule_conflict' }
      if (action === 'delete') return { deleted: rows.delete(id) }
      const updated = { ...row, ...patch, updatedAt:String(++n) }
      if (patch.active !== undefined) updated.status = patch.active ? 'active' : 'paused'
      rows.set(id, updated)
      return updated
    },
  }
  const memory = { state:new State(path), ctx:{ get:key => key === 'schedule' ? scheduler : undefined }, ranges:()=>[] }
  memory.state.set('cobotSession', 'main')
  t.after(() => { memory.state.close(); rmSync(path, {recursive:true, force:true, maxRetries:4}) })
  return { rows, memory, pending:(id='cobot') => pendingAutomationUpdates(memory.state, id),
    restart() { memory.state.close(); memory.state = new State(path) },
    main:() => new CoBotSchedules(memory, {}, ()=>true, ()=>true, async()=>{}) }
}

test('Routine opt-out survives reconciliation and restart; only explicit restore creates a new clock', async t => {
  const f = fixture(t)
  const main = f.main()
  await Promise.all([main.reconcile(),main.reconcile()])
  assert.equal(f.rows.size,1)
  assert(!f.pending())
  const [row] = f.rows.values()
  const remove = {action:'delete', id:row.id, updatedAt:row.updatedAt}
  await assert.rejects(main.automations({...remove, updatedAt:'old'}), /schedule_conflict/)
  await assert.rejects(main.cancel(row.id))
  assert(!f.pending())
  await main.automations(remove)
  await main.reconcile()
  f.restart()
  const next = f.main()
  await next.reconcile()
  assert(next.heartbeatRemoved)
  assert.equal(f.rows.size,0)
  const deletion = f.pending()
  assert.deepEqual(deletion.changes, [{id:row.id, action:'delete', type:'heartbeat'}])
  const restore = { action:'create', type:'heartbeat', timing }
  await assert.rejects(next.automations({...restore, text:'custom prompt'}), /invalid_input/)
  const restores = await Promise.allSettled([next.automations(restore), next.automations(restore)])
  assert.equal(restores.filter(r => r.status === 'fulfilled').length,1)
  deletion.acknowledge()
  assert.deepEqual(f.pending().changes.map(c => c.action), ['create'])
  f.pending().acknowledge()
  assert(!f.pending())
  assert(!next.heartbeatRemoved)
  await next.reconcile()
  assert.equal(f.rows.size,1)
  const [updated] = f.rows.values()
  assert.notEqual(updated.id,row.id)
  assert.equal(updated.everySeconds, timing.every_seconds)
})

test('Panel updates are scoped to a room, exclude private content and ignore failed or model-initiated edits', async t => {
  const f = fixture(t)
  const store = new CrewStore(f.memory.state)
  const owner = store.saveBot({name:'Helper'}).id
  const other = store.saveBot({name:'Other'}).id
  const plans = crewAutomations(f.memory, store, ()=>true)
  const panel = args => plans.manage({owner,...args}, ()=>true, true)
  const create = {action:'create', owner, title:'private title', text:'private prompt', type:'reminder', timing}
  await plans.manage(create)
  assert(!f.pending(owner))
  const { id } = await panel(create)
  const row = f.rows.get(id)
  await assert.rejects(panel({action:'delete', id, updatedAt:row.updatedAt, owner:other}))
  await assert.rejects(panel({action:'delete', id, updatedAt:'stale'}), /schedule_conflict/)
  row.executionActive = true
  await assert.rejects(panel({action:'delete', id, updatedAt:row.updatedAt}), /conflict/)
  assert(f.rows.has(id))
  row.executionActive = false
  await panel({action:'pause', id, updatedAt:row.updatedAt})
  await panel({action:'delete', id, updatedAt:f.rows.get(id).updatedAt})
  assert(!f.rows.has(id))
  assert(!f.pending() && !f.pending(other))
  const batch = f.pending(owner)
  assert.deepEqual(batch.changes.map(r => r.action), ['create','pause','delete'])
  assert(!JSON.stringify(batch).includes('private'))
  plans.detach(owner)
  assert(!f.pending(owner))
})

test('Receipts stay bounded and acknowledging an older request cannot lose concurrent changes', t => {
  const f = fixture(t)
  const put = id => queueAutomationUpdate(f.memory.state, 'cobot', {id,action:'update'})
  for (let i=0;i<50;i++) put(String(i))
  const first = f.pending()
  assert(first.changes.length < 50 && first.changes.at(-1).id === '49')
  put('49')
  first.acknowledge()
  first.acknowledge()
  assert.deepEqual(f.pending().changes,[{id:'49',action:'update'}])
})
