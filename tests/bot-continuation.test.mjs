import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { State } from '../packages/collaboration/assistant/core/state.ts'
import { CrewStore } from '../packages/collaboration/assistant/core/cobot-crew-store.ts'
import { Ledger } from '../packages/collaboration/assistant/core/cobot-ledger.ts'
import { projects } from '../packages/collaboration/assistant/core/cobot-projects.ts'
import { setDispatchPolicy } from '../packages/collaboration/assistant/core/cobot-dispatch-policy.ts'

const exhausted = { provider: 'account-a', model: 'shared', reasoningEffort: 'high' }
const backup = { provider: 'account-b', model: 'shared' }

function fixture(t, { goal = false, budget = 4, privateBot = false } = {}) {
  const path = realpathSync(mkdtempSync(join(tmpdir(), 'ov-continue-')))
  const state = new State(path)
  t.after(() => { state.close(); rmSync(path, { recursive: true, force: true }) })
  const ledger = new Ledger(state)
  const human = seq => ({ seq, type: 'user/message', data: { id: 'user-' + seq, source: { kind: 'user' },
    content: [{ type: 'text', text: 'Resume the original work.' }] } })
  const conversation = [{ seq: 1, type: 'turn/start', data: {} }, human(2), { seq: 3, type: 'turn/end' },
    { seq: 4, type: 'turn/start', data: {} }, human(5)]
  const owner = { id: 'coordinator', session: { id: 'coordinator', header: { createdAt: 1 }, snapshotEvents: () => conversation } }
  const bot = privateBot && new CrewStore(state).saveBot({ name: 'Helper', workspaceIds: ['workspace'] }, ['workspace'])
  const task = ledger.start('user', 2, 'job', budget, { session: owner.session, owner: conversation.find(e => e.seq === 2),
    ...(bot && { room: bot.id, botId: bot.id }) })
  const { row } = ledger.reserve(task.id, 'workspace', path, 'part', 1)
  const { sessionId } = row
  ledger.delivered(row, goal ? 'goal' : 'message', 'first', { owner: bot ? -1 : 2, language: 'en' })
  const source = goal ? { kind: 'goal', goalId: 'first' } : { kind: 'cobot', taskId: task.id }
  const events = [{ seq: 1, type: 'turn/start', data: {} }, { seq: 2, type: 'user/message', data: { id: 'first', source } }]
  const calls = [], selections = []
  let selected = exhausted
  const target = { id: sessionId, status: 'idle', inbox: { nextTurn: [], nextStep: [] },
    session: { id: sessionId, header: { createdAt: 2, cwd: path }, snapshotEvents: () => events, get seq() { return events.length } },
    model: { current: () => selected, select(route) { selections.push(route); selected = route } },
    followup(msg) { calls.push({ msg, selected, sessionId }) } }
  const llm = { isModelInCatalog: async (provider, model) => [exhausted, backup].some(m => m.provider === provider && m.model === model),
    resolveCallConfig: async route => { if (route.reasoningEffort === 'bad') throw { code: 'UNSUPPORTED_REASONING_EFFORT' } } }
  const liveGoal = { id: 'first', phase: 'blocked', revision: 1, roundsStarted: 1, maxGoalRounds: 2 }
  const services = {
    llm, profileContext: { installAnchor: resolve('package.json') },
    workspaceRegistry: { list: () => [{ path, sessionIds: [sessionId], id: 'workspace' }], get() { return this.list()[0] } },
    goals: goal ? { get: () => liveGoal, pause() {}, resume(agent, ref) {
      assert.equal(agent, target)
      calls.push({ ref, selected, sessionId })
      return Object.assign(liveGoal, { phase: 'active', revision: 2 })
    } } : undefined,
    sessions: { async flush(session) { assert.equal(session, target.session); return true } },
  }
  const ctx = { agents: new Map([[sessionId, target]]), get: key => services[key], workingDirectory: { get: () => path } }
  const memory = { ctx, state, settings: () => ({ workspaces: ['workspace'], dailyBudget: 3 }),
    permissions: () => true, project: () => undefined, stop: new AbortController() }
  const api = projects(memory, ledger, () => true)
  const header = config => api.onEvent(target, { type: 'request/header', data: { header: { config } } })
  header(exhausted)
  events.push({ seq: 3, type: 'turn/end', data: { reason: { kind: 'failure', failure: { status: 402 } } } })
  ledger.update(row, goal ? 'blocked' : 'failed')
  const manage = (args = {}) => api.manage(owner, { action: goal ? 'resume' : 'continue',
    taskId: task.id, sessionId, ...args }, () => true, memory.stop.signal)
  const policy = (models, mode = 'auto') => setDispatchPolicy(state, 'cobot', { models, mode, preference: 'balanced' })
  return { task, owner, target, ledger, calls, selections, manage, api, header, events, llm, policy, memory, services,
    row: () => ledger.find(sessionId) }
}

test('quota recovery changes only the original project session, keeps history and charges one round', async t => {
  const f = fixture(t)
  const failed = await f.manage({ action: 'status' })
  assert.equal(failed.issue, 'model_quota')
  assert.equal(failed.execution.provider, exhausted.provider)
  const before = f.ledger.task(f.task.id).remaining
  const result = await f.manage(backup)
  assert.equal(result.sessionId, f.target.id)
  assert.deepEqual(result.execution, backup)
  assert.equal(f.api.execution(f.row()).provider, backup.provider)
  assert.equal(f.ledger.projects(f.task.id).length, 1)
  assert.deepEqual(f.selections, [backup])
  assert.equal(f.calls.length, 1)
  const sent = f.calls[0]
  assert.equal(sent.msg.source.taskId, f.task.id)
  assert.equal(sent.msg.id, f.row().messageId)
  assert.deepEqual(sent.selected, backup)
  assert.equal(f.ledger.task(f.task.id).remaining, before - 1)
  await f.manage(exhausted)
  assert.equal(f.calls.length, 1)
  assert.deepEqual(f.selections, [backup])
  f.events.push({ type: 'turn/start', seq: 4 }, { type: 'user/message', seq: 5, data: sent.msg })
  f.header(backup)
  assert.equal(f.api.execution(f.row()).provider, backup.provider)
})

test('continuation without an explicit switch keeps an allowed project selection even when another account comes first', async t => {
  const f = fixture(t)
  f.policy([backup, exhausted])
  await f.manage()
  assert.equal(f.selections.length, 0)
  assert.deepEqual(f.calls[0].selected, exhausted)
})

test('switching requires an exact allowed route and a current owner, without spending on rejection', async t => {
  const f = fixture(t)
  const before = f.ledger.task(f.task.id)
  await assert.rejects(f.manage({ model: backup.model }), /invalid_input/)
  await assert.rejects(f.manage({ provider: 'unknown', model: 'unknown' }), /model_unavailable/)
  await assert.rejects(f.manage({ ...backup, reasoningEffort: 'bad' }), /unsupported_reasoning_effort/)
  for (const mode of ['fixed', 'auto']) {
    f.policy([exhausted], mode)
    await assert.rejects(f.manage(backup), /model_unavailable/)
  }
  f.policy([backup])
  await assert.rejects(f.api.continueProject(f.row(), 'test', () => true, undefined, { selection: backup }),
    /direct_request_required/)
  f.llm.resolveCallConfig = async () => f.policy([exhausted])
  await assert.rejects(f.manage(backup), /model_unavailable/)
  assert.deepEqual(f.ledger.task(f.task.id), before)
  assert.equal(f.row().status, 'failed')
  assert.equal(f.selections.length + f.calls.length, 0)
})

test('an intervening human turn, busy agent or lost permission prevents model changes', async t => {
  const f = fixture(t)
  f.target.inbox.nextTurn.push({})
  await assert.rejects(f.manage(backup), /still_running/)
  f.target.inbox.nextTurn.pop()
  f.llm.resolveCallConfig = async () => { f.memory.permissions = () => false }
  await assert.rejects(f.manage(backup), /workspace_unavailable/)
  f.memory.permissions = () => true
  f.llm.resolveCallConfig = async () => {}
  f.events.push({ seq: 4, type: 'user/message', data: { source: { kind: 'user' } } })
  await assert.rejects(f.manage(backup), /open_project_session/)
  assert.equal(f.selections.length + f.calls.length, 0)
})

test('an ended failure can be reopened only in the original owner session and within budget', async t => {
  const f = fixture(t)
  f.ledger.closeTask(f.task.id, 'ended')
  f.owner.session.header.createdAt++
  await assert.rejects(f.manage(backup), /task_unavailable/)
  f.owner.session.header.createdAt--
  f.target.model.select = () => { throw Error('selection refused') }
  await assert.rejects(f.manage(backup), /selection refused/)
  assert.equal(f.ledger.task(f.task.id).status, 'ended')
  assert.equal(f.row().messageId, 'first')
  const other = fixture(t, { budget: 1 })
  other.ledger.closeTask(other.task.id, 'ended')
  await assert.rejects(other.manage(backup), /task_budget_exhausted/)
  assert.equal(other.selections.length + other.calls.length, 0)
  const retry = fixture(t)
  retry.ledger.closeTask(retry.task.id, 'ended')
  await retry.manage(backup)
  assert.equal(retry.ledger.task(retry.task.id).status, 'active')
  assert.equal(retry.ledger.projects(retry.task.id).length, 1)
})

test('a blocked goal can switch the execution account without starting another goal', async t => {
  const f = fixture(t, { goal: true })
  await f.manage(backup)
  assert.deepEqual(f.calls, [{ ref: { id: 'first', revision: 1 }, selected: backup, sessionId: f.target.id }])
  assert.equal(f.row().goalId, 'first')
  assert.equal(f.row().status, 'running')
})

test('private Bot retry intersects the primary and member model pools and binds a fresh message before switching', async t => {
  const f = fixture(t, { privateBot: true })
  const bot = f.ledger.taskBot(f.task.id)
  f.policy([exhausted], 'fixed')
  setDispatchPolicy(f.memory.state, bot, { mode: 'fixed', models: [backup], preference: 'balanced' })
  const before = f.ledger.task(f.task.id).remaining
  let bound = false
  const retry = selection => f.api.continueProject(f.row(), 'Check prior work', () => true, undefined,
    { selection, bindPrivateRequest: () => { bound = true } })
  await assert.rejects(retry(exhausted), /model_unavailable/)
  assert.equal(bound, false)
  await assert.rejects(f.api.continueProject(f.row(), 'Try again', () => true), /model_quota/)
  await assert.rejects(retry(backup), /model_unavailable/)
  assert.equal(bound, false)
  assert.equal(f.calls.length, 0)
  f.policy([exhausted, backup], 'auto')
  await retry(backup)
  assert.equal(bound, true)
  assert.deepEqual(f.selections, [backup])
  assert.equal(f.ledger.task(f.task.id).remaining, before)
  assert.equal(f.calls.length, 1)
})

test('resume and continuation cannot silently reuse an account removed from the primary pool', async t => {
  for (const goal of [true, false]) {
    const f = fixture(t, {goal})
    f.policy([backup])
    const before = f.ledger.task(f.task.id).remaining
    await assert.rejects(f.manage(), /model_unavailable/)
    assert.equal(f.calls.length + f.selections.length, 0)
    assert.equal(f.ledger.task(f.task.id).remaining, before)
  }
})

test('a rejected goal resume restores the old model and allows a later retry', async t => {
  const f = fixture(t, { goal: true })
  const { resume } = f.services.goals
  f.services.goals.resume = () => { throw Error('host refused') }
  await assert.rejects(f.manage(backup), /host refused/)
  assert.deepEqual(f.target.model.current(), exhausted)
  assert.equal(f.row().status, 'blocked')
  f.services.goals.resume = resume
  await f.manage(backup)
  assert.equal(f.calls.length, 1)
})

test('a stale delivery or an ended task with a stop request cannot switch models', async t => {
  const f = fixture(t)
  f.ledger.recordStop(f.task.id, f.owner.session)
  f.ledger.closeTask(f.task.id, 'ended')
  await assert.rejects(f.manage(backup), /task_unavailable|direct_request_required/)
  assert.equal(f.selections.length, 0)
  const other = fixture(t)
  other.llm.resolveCallConfig = async () => {
    other.ledger.continueWork(other.row(), 4, 'intervening')
    other.ledger.update(other.row(), 'failed')
  }
  await assert.rejects(other.manage(backup), /task_unavailable/)
  assert.equal(other.row().messageId, 'intervening')
  assert.equal(other.calls.length + other.selections.length, 0)
})

test('worker supplement belongs to one active assignment and cannot enter later turns', async t=>{
  const f=fixture(t)
  f.memory.writable=()=>true
  f.memory.hidden=()=>false
  await f.manage(backup)
  f.target.status='running'
  const started={seq:4,type:'turn/start',data:{}}
  f.events.push(started,{seq:5,type:'user/message',data:f.calls[0].msg})
  f.api.onEvent(f.target,started)
  const row=f.row()
  assert.equal(f.api.project(row).supplementToken,undefined)
  const {supplementToken: token}=f.api.visibleTask(f.ledger.task(row.taskId),true).projects.find(p=>p.sessionId===row.sessionId)
  assert(token)
  assert.throws(()=>f.api.supplement(row,f.target,'stale','x'))
  f.api.supplement(row,f.target,token,'verify')
  assert.throws(()=>f.api.supplement(row,f.target,token,'again'))
  assert.equal(f.api.takeAddition(row,f.target),'verify')
  assert.throws(()=>f.api.supplement(row,f.target,token,'duplicate'))
  assert.equal(f.api.takeAddition(row,f.target),undefined)
  const end={seq:7,type:'turn/end',data:{reason:{kind:'completed'}}}
  f.events.push({seq:6,type:'assistant/message',data:{message:{content:[{type:'text',text:'OV_RESULT blocked\nNo video'}]}}},end)
  f.target.status='idle'
  f.api.onEvent(f.target,end)
  assert.equal(f.row().status,'complete')
  const project=f.api.project(f.row())
  assert.equal(project.status,'ended')
  assert.equal(project.receipt.outcome,'blocked')
  assert.throws(()=>f.api.supplement(row,f.target,token,'stale'))
})

test('a late job failure prevents dependent completion and a stale supplement cannot leak into a new turn',async t=>{
  const f=fixture(t)
  f.memory.writable=()=>true
  f.memory.hidden=()=>false
  await f.manage(backup)
  f.target.status='running'
  const started={seq:4,type:'turn/start',data:{}}
  f.events.push(started,{seq:5,type:'user/message',data:f.calls[0].msg})
  f.api.onEvent(f.target,started)
  const row=f.row()
  const view=()=>f.api.visibleTask(f.ledger.task(row.taskId),true).projects.find(p=>p.sessionId===row.sessionId)
  f.api.supplement(row,f.target,view().supplementToken,'pending request')
  assert.equal(view().supplementQueued,true)
  const end={seq:8,type:'turn/end',data:{reason:{kind:'completed'}}}
  f.events.push({seq:6,type:'job/registered',data:{jobId:'q'}},{seq:7,type:'assistant/message',data:{message:{content:[{type:'text',text:'queued'}]}}},end)
  f.target.status='idle'
  f.api.onEvent(f.target,end)
  assert.equal(f.row().status,'running')
  assert.equal(view().unapplied,'pending request')
  const later={seq:9,type:'job/settled',data:{jobId:'q',status:'failed'}}
  f.events.push(later)
  f.api.onEvent(f.target,later)
  assert.equal(view().receipt.outcome,'failed')
  assert.equal(view().status,'failed')
  assert.equal(f.api.takeAddition(row,f.target),undefined)
})

test('a restarted coordinator shows an unapplied draft, rotates its authority and confirms only the host echo',async t=>{
  const f=fixture(t)
  f.memory.writable=()=>true
  f.memory.hidden=()=>false
  await f.manage(backup)
  f.target.status='running'
  const started={seq:4,type:'turn/start',data:{}}
  f.events.push(started,{seq:5,type:'user/message',data:f.calls[0].msg})
  f.api.onEvent(f.target,started)
  const row=f.row()
  const view=api=>api.visibleTask(f.ledger.task(row.taskId),true).projects.find(p=>p.sessionId===row.sessionId)
  const token=view(f.api).supplementToken
  f.api.supplement(row,f.target,token,'verify again')
  const restarted=projects(f.memory,f.ledger,()=>true)
  assert.equal(restarted.takeAddition(row,f.target),undefined)
  const saved=view(restarted)
  assert.equal(saved.unapplied,'verify again')
  assert.notEqual(saved.supplementToken,token)
  assert.throws(()=>restarted.supplement(row,f.target,token,'verify again'))
  restarted.supplement(row,f.target,saved.supplementToken,saved.unapplied)
  assert.equal(restarted.takeAddition(row,f.target),'verify again')
  assert(!view(restarted).supplementReceived)
  f.events.push({seq:6,type:'user/message',data:{source:{kind:'ovbot-supplement'},content:[{type:'text',text:'verify again'}]}})
  assert(view(restarted).supplementReceived)
  assert(!view(restarted).unapplied)
  assert.equal(restarted.takeAddition(row,f.target),undefined)
})
