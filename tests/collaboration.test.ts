import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import type { SessionEvent } from '@deepseek-ai/dsh-session'
import { action, planner, view } from '../packages/collaboration/actions.ts'
import {
  clean,
  continueJob,
  create,
  dependencies,
  fresh,
  learn,
  Ledger,
  queue,
  ready,
  role,
} from '../packages/collaboration/board.ts'
import { attention, botRole, isBotRole, emptyRole, type Job, type Workspace } from '../packages/collaboration/contracts.ts'
import { Engine } from '../packages/collaboration/engine.ts'
import {
  allowsStep,
  meter,
  permitted,
  receipt,
  routeQuotes,
  summarize,
  type Agent,
  type Services,
} from '../packages/collaboration/execution.ts'
import { checkout, git, inspect, integrate, issues, repository } from '../packages/collaboration/integration.ts'

const space: Workspace = { id: 'w', title: 'Project', sessions: ['first', 'second'], root: '/root' }
const request = {
  title: 'Inspect',
  brief: 'Describe changes',
  roleId: 'review',
  workspace: space.id,
  root: space.root,
}
const stamp = ({ id, revision }: Job) => ({ id, revision })
const record = (type: string, data: object, seq: number) =>
  ({ type, data, time: 1000 + seq, seq }) as unknown as SessionEvent
const user = (id: string, text: string, seq: number, kind = 'user') =>
  record('user/message', { id, source: { kind }, content: [{ type: 'text', text }] }, seq)
const reply = (text: string, seq: number, step = 1) =>
  record(
    'assistant/message',
    {
      turn: 1,
      step,
      stream: [],
      message: { content: [{ type: 'text', text }] },
      usage: { inputTokens: 10, outputTokens: 5, cacheReadTokens: 3, totalTokens: 18 },
    },
    seq
  )
const end = record('turn/end', { turn: 1, reason: { kind: 'completed' } }, 8)
const turn = (id: string) => [
  record('turn/start', { turn: 1 }, 0),
  record('step/start', { turn: 1, step: 1 }, 1),
  user(id, 'request', 2),
  user('internal', 'private reminder', 3, 'runtime-context'),
  record('request/header', { header: { config: { provider: 'fake', model: 'test' } } }, 4),
  reply('answer', 5),
  end,
]
function fixture(db = new Ledger()) {
  const spaces = structuredClone([space])
  const sent: string[] = [],
    cancelled: string[] = [],
    events: SessionEvent[] = []
  const agents = new Map<string, Agent>()
  const host: Services = {
    list: () => spaces,
    events: async () => events,
    agent: (id) => agents.get(id),
    busy: () => false,
    service: (id) => id,
    async create(job) {
      const id = job.session!
      spaces[0]!.sessions.push(id)
      const agent: Agent = {
        id,
        status: 'idle',
        model: { select() {}, current: () => ({ provider: 'fake', model: 'test' }) },
        session: { snapshotEvents: () => events, header: {} },
        followup() {},
        cancel() {
          cancelled.push(id)
        },
      }
      agents.set(id, agent)
      return agent
    },
    async send(a, m) {
      sent.push(m.id)
      a.status = 'running'
    },
  }
  const e = new Engine(db, host)
  const draft = async (extra: object = {}) => {
    await action(e, { ...request, ...extra, action: 'create' })
    return e.state.jobs[0]!
  }
  const dispatch = async (extra: object = {}) => {
    const job = await draft(extra)
    await action(e, { action: 'queue', ...stamp(job), previous:e.state.roles.find(r=>r.id===job.roleId) })
    await new Promise((resolve) => setImmediate(resolve))
    return e.row(job.id)
  }
  return { e, host, dispatch, draft, spaces, events, sent, cancelled, agents }
}

test('ledger: stale instance cannot overwrite a delivery or a failed transaction', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'ov-board-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const file = join(dir, 'board.sqlite')
  const first = new Ledger(file),
    second = new Ledger(file)
  try {
    first.update((s) => create(s, space, request))
    assert.throws(() =>
      first.update((s) => {
        s.jobs = []
        throw Error()
      })
    )
    assert.equal(first.state.jobs.length, 1)
    assert.throws(() => second.update((s) => create(s, space, request)), /changed/)
  } finally {
    first.close()
    second.close()
  }
  const opened = new Ledger(file)
  assert.equal(opened.state.jobs.length, 1)
  opened.close()
})

test('scheduler: role snapshot, dependency cycle, capacity and same checkout writes', () => {
  const s = fresh()
  const writer = create(s, space, { ...request, roleId: 'develop' }),
    child = create(s, space, { ...request, roleId: 'test', depends: [writer.id] })
  assert.throws(() => dependencies(s, [child.id], writer.id))
  queue(s, writer)
  queue(s, child)
  s.roles.find((r) => r.id === 'develop')!.steps = 3
  assert.notEqual(writer.policy!.steps, 3)
  assert(!ready(s, child))
  writer.status = 'done'
  assert(ready(s, child))
  child.status = 'running'
  const other = create(s, space, { ...request, roleId: 'develop' })
  queue(s, other)
  assert(!ready(s, other))
  other.isolated = true
  assert(ready(s, other))
  other.status = 'starting'
  const extra = create(s, space, { ...request, roleId: 'develop', isolated: true })
  queue(s, extra)
  assert(!ready(s, extra))
  const review = create(s, space, request)
  queue(s, review)
  assert(ready(s, review))
})

test('roles: invalid allowlists and limits rejected, readers do not inherit writes', () => {
  assert.throws(() => role({ ...emptyRole, name: 'x', review: true, tools: ['bash'] }))
  assert.throws(() => role({ ...emptyRole, name: 'x', steps: Infinity }))
  const r = role({ ...emptyRole, name: 'r', review: true })
  assert(permitted(r, 'read'))
  for (const tool of ['write', 'bash', 'powershell', 'call', 'spawn_agent', 'openvulcan_tasks'])
    assert(!permitted(r, tool))
  assert(!permitted({ ...r, tools: ['read'] }, 'grep'))
  assert(
    !clean('token: secretvalue\n-----BEGIN PRIVATE KEY-----\nprivate\n-----END PRIVATE KEY-----').includes(
      'secretvalue'
    )
  )
  assert.equal(clean('Bearer abcdef0123456789'), 'Bearer [hidden]')
})

test('receipt: synthetic context and first step included, later replies excluded, usage attributed once', () => {
  const events = [...turn('target'), user('new', 'personal', 9), reply('private', 10)]
  const part = receipt(events, 'target')!
  assert.equal(part.outcome, 'completed')
  assert.equal(part.result, 'answer')
  assert.equal(summarize(turn('target')), 'request\n\nanswer\n\n[DSH: completed]')
  assert.equal(receipt(events, 'absent'), undefined)
  const { steps, meter: usage } = meter(part.slice, (id) => id)
  assert.equal(steps, 1)
  assert.equal(usage.total, 18)
  assert.equal(usage.unknown, 1)
  assert(!receipt([...turn('target').slice(0, -1), user('new', 'private', 7), end], 'target')!.result)
  assert(!summarize([reply('prior', 1), user('later', 'new', 2)]).includes('prior'))
})

test('limits: guard survives steering and denies further steps with missing usage or prices', async (t) => {
  const { e, dispatch, events, agents } = fixture()
  t.after(() => e.dispose())
  const j = await dispatch(),
    a = agents.get(j.session!)!
  assert(e.step(a, a.model.current()!, [{ id: j.message }]))
  events.push(...turn(j.message!).slice(0, -1))
  e.observe(j.id, events)
  const current = e.row(j.id)
  for (const patch of [{ steps: 1 }, { tokens: 18 }, { cost: 1 }])
    assert(!allowsStep({ ...current, policy: { ...current.policy!, ...patch } }))
  assert(!allowsStep({ ...current, meter: undefined, policy: { ...current.policy!, tokens: 500 } }))
  assert(e.guard(a, 'write'))
  assert(!e.guard(a, 'read'))
  events.push(user('extra', 'private', 7))
  e.observe(j.id, events)
  assert(e.guard(a, 'write'))
  assert(!e.step(a, a.model.current()!, []))
  e.observe(j.id, [...events, end])
  assert.equal(e.row(j.id).status, 'failed')
  assert(!e.row(j.id).result)
  assert(!e.guard(a, 'write'))
})

test('dispatch: only once, no replay, stop specific running job and release on turn end', async (t) => {
  const { e, dispatch, events, sent, cancelled } = fixture()
  t.after(() => e.dispose())
  const j = await dispatch()
  events.push(...turn(j.message!).slice(0, -1))
  await e.recover()
  e.pump()
  assert.equal(sent.length, 1)
  e.stop(j.id)
  assert.deepEqual(cancelled, [j.session])
  e.observe(j.id, [...events, end], true)
  assert.equal(e.row(j.id).status, 'cancelled')
  e.observe(j.id, [...events, end], true)
  await e.recover()
  assert.equal(sent.length, 1)
})

test('recovery: rejected before message, ambiguous delivery after restart and completed handoff', async (t) => {
  const { e, dispatch, agents, sent, events } = fixture()
  t.after(() => e.dispose())
  const blocked = await dispatch()
  e.observe(blocked.id, [end], true)
  assert.equal(e.row(blocked.id).status, 'failed')
  const job = await dispatch()
  agents.clear()
  await e.recover()
  assert.equal(e.row(job.id).status, 'uncertain')
  const complete = await dispatch()
  events.push(...turn(complete.message!))
  await e.recover()
  assert.equal(e.row(complete.id).status, 'review')
  assert.equal(sent.length, 3)
})

test('link: passive tracking never cancels a host conversation or links system reminders', async (t) => {
  const { e, events, sent, cancelled } = fixture()
  t.after(() => e.dispose())
  events.push(...turn('existing').slice(0, -1))
  const input = { ...request, action: 'link', session: 'first' }
  await action(e, input)
  assert.equal(e.state.jobs[0]!.message, 'existing')
  await assert.rejects(action(e, input), /duplicate/)
  events.push(user('new', 'follow-up', 8))
  await assert.rejects(action(e, input), /busy/)
  assert.equal(e.state.jobs.length, 1)
  e.stop(e.state.jobs[0]!.id)
  assert.deepEqual(sent, [])
  assert.deepEqual(cancelled, [])
})

test('planner: individual opt-in, draft-only, deduplicated, receipt approval and revocation', async (t) => {
  const { e, spaces, sent } = fixture()
  t.after(() => e.dispose())
  const propose = (id = 'first') => planner(e, id, { ...request, action: 'propose' }, 'call')
  assert.throws(() => propose())
  const coordinate = (session: string, enabled = true) =>
    action(e, { action: 'coordinate', ...request, session, enabled })
  await coordinate('first')
  await coordinate('second')
  propose()
  propose()
  assert.equal(e.state.jobs.length, 1)
  assert.equal(sent.length, 0)
  const j = e.state.jobs[0]!
  assert.equal(j.status, 'draft')
  e.change(j.id, (row) => {
    row.result = 'public'
    row.status = 'review'
  })
  const result = (who: string) => planner(e, who, { action: 'result', id: j.id }, 'get')
  assert.throws(() => result('first'))
  await action(e, { action: 'return', ...stamp(e.row(j.id)) })
  assert.equal((result('first') as { result: string }).result, 'public')
  assert.throws(() => result('second'))
  await coordinate('first', false)
  await coordinate('first')
  assert.throws(() => result('first'))
  spaces[0]!.root = '/other'
  assert.equal(view(e).jobs.length, 0)
  assert.throws(() => propose())
  await assert.rejects(action(e, { action: 'archive', ...stamp(e.row(j.id)) }))
})

test('roles: change between preview and dispatch invalidates confirmation, cost guard fails closed', async (t) => {
  const { e, draft, sent } = fixture()
  t.after(() => e.dispose())
  const j = await draft()
  const r = e.state.roles.find((r) => r.id === 'review')!
  await action(e, { action: 'role', previous: r, value: { ...r, cost: 1 } })
  await assert.rejects(action(e, { action: 'queue', ...stamp(j) }), /changed/)
  await action(e, { action: 'queue', ...stamp(e.row(j.id)) })
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(e.row(j.id).issue, 'pricing')
  assert.equal(sent.length, 0)
})

test('learning: no tool arguments, failures or automatic activation, require distinct accepted sessions', () => {
  const s = fresh()
  const events = [
    record(
      'assistant/message',
      {
        turn: 1,
        step: 1,
        stream: [],
        message: {
          content: [
            { type: 'tool-call', id: 'x', name: 'read', input: { path: 'private' } },
            { type: 'tool-call', id: 'y', name: 'write' },
          ],
        },
      },
      1
    ),
    record('tool/result', { message: { source: { callId: 'x' } } }, 2),
    record('tool/result', { message: { source: { callId: 'y' }, isError: true } }, 3),
  ]
  const { actions } = meter(events, (id) => id)
  assert.deepEqual(actions, ['read'])
  const a = create(s, space, request),
    b = create(s, space, request)
  for (const j of [a, b]) {
    queue(s, j)
    j.status = 'done'
    j.actions = actions
    j.session = 'one'
  }
  learn(s, b)
  assert.equal(s.notes.length, 0)
  s.learning = true
  learn(s, b)
  assert.equal(s.notes.length, 0)
  b.session = 'two'
  learn(s, b)
  learn(s, b)
  assert.equal(s.notes.length, 1)
  assert(!s.notes[0]!.active)
  assert(!s.notes[0]!.body.includes('private'))
})

test('follow-up: fixed public endpoint and generated item URLs only, no automatic dispatch', async (t) => {
  for (const s of ['https://elsewhere', 'foo/bar/extra', 'org/..', 'org/repo?x']) assert.throws(() => repository(s))
  const request: typeof fetch = async (input, init) => {
    assert.equal(new URL(String(input)).hostname, 'api.github.com')
    assert.equal(init?.redirect, 'error')
    return Response.json([
      { number: 4, title: 'PR', pull_request: {}, url: 'https://elsewhere' },
      { number: -1, title: 'bad' },
    ])
  }
  const rows = await issues('Owner/Repo', new AbortController().signal, request)
  assert.deepEqual(
    rows.map((r) => r.source),
    ['https://github.com/owner/repo/pull/4']
  )
  const { e, draft } = fixture()
  t.after(() => e.dispose())
  const job = await draft()
  e.change(job.id, (j) => {
    j.due = Date.now() - 1
    j.status = 'done'
  })
  assert(attention(e.row(job.id)))
  await action(e, { action: 'archive', ...stamp(e.row(job.id)) })
  assert(!attention(e.row(job.id)))
})

test('git: verify shared repository, reviewed commit, dirty checkout and human fast-forward', async (t) => {
  const tmp = mkdtempSync(join(tmpdir(), 'ov-git-'))
  t.after(() => rmSync(tmp, { force: true, recursive: true }))
  const root = join(tmp, 'project'),
    path = join(root, '.agents', 'worktrees', 'checkout')
  await git(tmp, 'init', '-b', 'main', root)
  const commit = (cwd: string) =>
    git(
      cwd,
      '-c',
      'user.email=test@example.invalid',
      '-c',
      'user.name=Test',
      '-c',
      'commit.gpgsign=false',
      'commit',
      '-am',
      'change'
    )
  writeFileSync(join(root, 'doc'), 'first\n')
  writeFileSync(join(root, '.gitignore'), '/local.txt\n')
  await git(root, 'add', 'doc', '.gitignore')
  await commit(root)
  const base = await checkout(root)
  await git(root, 'worktree', 'add', '-b', 'review', path, base.base)
  const job = create(fresh(), { ...space, root }, request)
  job.tree = { ...base, branch: 'review', path }
  job.status = 'review'
  assert.equal((await inspect(job)).reason, 'empty')
  writeFileSync(join(path, 'doc'), 'edit\n')
  assert.equal((await inspect(job)).reason, 'dirty')
  await commit(path)
  writeFileSync(join(root, 'new-file'), 'untracked')
  assert.equal((await inspect(job)).reason, 'dirty')
  rmSync(join(root, 'new-file'))
  const first = await inspect(job)
  assert(first.canMerge)
  assert(first.patch.includes('+edit'))
  await assert.rejects(integrate(job, first.head, () => false))
  writeFileSync(join(path, 'doc'), Buffer.from([0, 1, 2, 3]))
  await commit(path)
  assert.equal((await inspect(job)).reason, 'large')
  writeFileSync(join(path, 'local.txt'), 'checked in\n')
  await git(path, 'add', '-f', 'local.txt')
  writeFileSync(join(path, 'doc'), 'later\n')
  await commit(path)
  await assert.rejects(integrate(job, first.head, () => true))
  assert.equal((await checkout(root)).base, base.base)
  const current = await inspect(job)
  writeFileSync(join(root, 'local.txt'), 'preserve')
  await assert.rejects(integrate(job, current.head, () => true))
  assert.equal(readFileSync(join(root, 'local.txt'), 'utf8'), 'preserve')
  assert.equal((await checkout(root)).base, base.base)
  rmSync(join(root, 'local.txt'))
  await integrate(job, current.head, () => true)
  assert.equal((await checkout(root)).base, current.head)
})

test('budget: explicit account pricing and cache rates, no double count on replacement', () => {
  const events = turn('cost')
  const attempt = record(
    'assistant/attempt',
    {
      turn: 1,
      step: 1,
      stream: [{ type: 'chunk', chunk: { type: 'usage', usage: { inputTokens: 4, outputTokens: 2 } } }],
    },
    4
  )
  events.splice(
    events.findIndex((e) => e.type === 'assistant/message'),
    0,
    attempt
  )
  const result = meter(events, (id) => id, {
    prices: [],
    stale: false,
    revision: 'local',
    updated: 1,
    choices: { [JSON.stringify(['fake', 'test'])]: { custom: { tiers: [{ above: 0, rates: [2, 4, 1, 1] }] } } },
  })
  assert.equal(result.meter.requests, 1)
  assert.equal(result.meter.total, 18)
  assert.equal(result.meter.cost, (10 * 2 + 5 * 4 + 3) / 1e6)
})

test('scheduler: cancelled predecessor releases dependent to editable draft, no automatic retry', async (t) => {
  const { e, dispatch, draft, sent } = fixture()
  t.after(() => e.dispose())
  const parent = await draft()
  const pending = await dispatch({ depends: [parent.id] })
  assert.equal(pending.status, 'waiting')
  e.stop(parent.id)
  const paused = e.row(pending.id)
  assert.equal(paused.status, 'draft')
  assert.equal(paused.issue, 'dependency')
  await action(e, { action: 'revise', ...stamp(paused), ...request, depends: [] })
  assert.deepEqual(e.row(pending.id).depends, [])
  assert.equal(sent.length, 0)
})

test('lifecycle: disposal cancels only active delegation and releases scoped tool restrictions', async () => {
  const { e, dispatch, events, cancelled, host } = fixture()
  let masks = 0
  host.restrict = () => {
    masks++
    return () => {
      masks--
    }
  }
  const job = await dispatch()
  events.push(...turn(job.message!).slice(0, -1))
  assert.equal(masks, 1)
  e.dispose()
  assert.equal(masks, 0)
  assert.deepEqual(cancelled, [job.session])
})

test('permission: moved target or route cannot enter another step', async (t) => {
  const { e, dispatch, events, host, agents } = fixture()
  t.after(() => e.dispose())
  const job = await dispatch()
  const agent = agents.get(job.session!)!
  events.push(...turn(job.message!).slice(0, -1))
  assert(!e.step(agent, { provider: 'other', model: 'test' }, []))
  assert.equal(e.row(job.id).issue, 'route')
  e.observe(job.id, [...events, end])
  events.length = 0
  host.local = () => false
  const moved = await dispatch()
  assert.equal(moved.status, 'failed')
  assert.equal(moved.issue, 'checkout')
})

test('handoff: only approved notes and same-workspace receipts enter a new task', async (t) => {
  const { e, host, dispatch, draft, spaces } = fixture()
  t.after(() => e.dispose())
  const source = await draft()
  spaces.push({ ...space, id: 'other', root: '/other' })
  const second = await draft({ workspace: 'other', root: '/other' })
  e.change(source.id, (j) => {
    j.status = 'done'
    j.result = 'approvedReceipt'
  })
  e.change(second.id, (j) => {
    j.status = 'done'
    j.result = 'foreignReceipt'
  })
  for (const [job, body, active] of [
    [source, 'approvedNote', true],
    [source, 'draftNote', false],
    [second, 'foreignNote', true],
  ] as const) {
    await action(e, { action: 'note', title: 'n', job: job.id, body, active })
  }
  let delivered = ''
  host.send = async (_agent, m) => {
    delivered = JSON.stringify(m.content)
  }
  await dispatch({ depends: [source.id, second.id] })
  assert(delivered.includes('approvedReceipt') && delivered.includes('approvedNote'))
  assert(!/foreignReceipt|foreignNote|draftNote/.test(delivered))
})

test('follow-up: subscriptions share an in-flight read, deduplicate drafts and honor removal', async (t) => {
  const { host, e: fixtureEngine, sent } = fixture()
  fixtureEngine.dispose()
  let count = 0
  const e = new Engine(new Ledger(), host, async (repo) => {
    const id = ++count
    await new Promise((resolve) => setImmediate(resolve))
    return [{ title: 'Report', source: 'https://github.com/' + repo + '/issues/' + (id > 2 ? 2 : 1) }]
  })
  t.after(() => e.dispose())
  const input = { ...request, action: 'repo', repo: 'Owner/Repo' }
  await action(e, { ...input, enabled: true })
  await Promise.all([e.refresh(), e.refresh()])
  assert.equal(count, 1)
  await e.refresh()
  assert.equal(e.state.jobs.length, 1)
  assert.equal(e.state.jobs[0]!.status, 'draft')
  const sync = e.refresh()
  await action(e, { ...input, enabled: false })
  await sync
  assert.equal(e.state.jobs.length, 1)
  assert.equal(sent.length, 0)
})

test('lifecycle: cancellation during checkout preparation cannot launch work later', async (t) => {
  const { host, e, draft, sent } = fixture()
  t.after(() => e.dispose())
  const enter = host.create
  let release!: () => void
  const pause = new Promise<void>((resolve) => {
    release = resolve
  })
  host.create = async (job, signal) => {
    await pause
    return enter(job, signal)
  }
  const job = await draft()
  await action(e, { action: 'queue', ...stamp(job) })
  await new Promise((resolve) => setImmediate(resolve))
  e.stop(job.id)
  release()
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(e.row(job.id).status, 'cancelled')
  assert.equal(sent.length, 0)
})

test('route: adapter defaults appear in telemetry without mutating the dispatch selection', async (t) => {
  const { e, dispatch, events, agents } = fixture()
  t.after(() => e.dispose())
  const j = await dispatch()
  const agent = agents.get(j.session!)!
  const selection = agent.model.current()!
  events.push(
    ...turn(j.message!)
      .slice(0, -1)
      .map((event) =>
        event.type === 'request/header'
          ? record(
              'request/header',
              {
                header: {
                  config: { ...selection, reasoningEffort: 'high' },
                  adapterDefaults: { reasoningEffort: true },
                },
              },
              event.seq
            )
          : event
      )
  )
  e.observe(j.id, events)
  assert.deepEqual(e.row(j.id).route, selection)
  assert.equal(e.row(j.id).executedRoute?.reasoningEffort, 'high')
  assert(e.step(agent, selection, []))
  assert(!e.step(agent, { ...selection, reasoningEffort: 'low' }, []))
  assert.equal(e.row(j.id).issue, 'route')
})

test('quotes: use the selected account, retain zero rates, never invent prices for missing routes', () => {
  const pricing = {
    prices: [],
    stale: true,
    revision: '2027',
    updated: 1,
    choices: {
      [JSON.stringify(['acct', 'test'])]: {
        custom: { tiers: [{ above: 0, rates: [0, 20, 0, 0] as [number, number, number, number] }] },
      },
    },
  }
  const quote = routeQuotes((id) => id, pricing)
  assert.deepEqual(quote({ provider: 'acct', model: 'test' }), { input: 0, output: 0.02, stale: true })
  assert.equal(quote({ provider: 'other', model: 'test' }), undefined)
  assert.equal(
    routeQuotes((id) => id, { ...pricing, invalidMatches: true })({ provider: 'acct', model: 'test' }),
    undefined
  )
})

test('continuation: retains the original selection and checkout, never consumes intervening private turns', async (t) => {
  for (const takeover of [false, true]) {
    const { e, agents, events, sent, dispatch } = fixture()
    t.after(() => e.dispose())
    const job = await dispatch()
    events.push(...turn(job.message!))
    e.observe(job.id, events, true)
    agents.get(job.session!)!.status = 'idle'
    if (takeover) events.push(user('later', 'private', 9))
    await action(e, { action: 'continue', ...stamp(e.row(job.id)), brief: 'Run another check' })
    await new Promise((resolve) => setImmediate(resolve))
    const next = e.state.jobs.find((row) => row.parent === job.id)!
    assert.equal(next.session, job.session)
    assert.equal(e.row(job.id).result, 'answer')
    assert.equal(next.status, takeover ? 'failed' : 'running')
    assert.equal(sent.length, takeover ? 1 : 2)
    if (!takeover)
      await assert.rejects(action(e, { action: 'continue', ...stamp(e.row(job.id)), brief: 'again' }), /busy/)
  }
})

import { Team } from '../packages/collaboration/team.ts'
import { chooseRoute } from '../packages/collaboration/routing.ts'
import { crewTargets } from '../packages/collaboration/cobot/cobot-crew-chat.ts'
import { crewWebTools } from '../packages/collaboration/cobot/cobot-crew-web.ts'
import { feishuRead } from '../packages/collaboration/cobot/cobot-feishu.ts'
import type { Model } from '../packages/collaboration/bot-model.ts'
import type { Channels } from '../packages/collaboration/channels.ts'
const flushTeam = () => new Promise((resolve) => setImmediate(resolve))
const work = { action: 'delegate', key: 'test', roleId: 'review', workspace: 'w', text: 'Verify', title: 'Scope' }
async function bots(model: Model, options: object = {}, sources?: Channels) {
  const f = fixture()
  f.e.db.update((s) => {
    for (const b of s.roles) b.route = { provider: 'fake', model: 'test' }
  })
  const team = new Team(f.e, model, sources)
  const spec = {
    op: 'create',
    title: 'Test',
    members: ['develop', 'office'],
    workers: ['review'],
    targets: [space],
    rounds: 4,
    assignments: 4,
    memory: true,
    preference: 'balanced',
    automatic: true,
    ...options,
  }
  await team.command(spec)
  const room = () => team.view().rooms[0]!
  const command = (op: string, more: object = {}) =>
    team.command({
      op,
      room: room().id,
      revision: room().revision,
      actor: 'develop',
      text: 'Proceed',
      goal: room().active?.id,
      ...more,
    })
  return { ...f, team, room, command, spec }
}
test('assistant runs authorized worker once, accepts a real receipt and responds in the originating room', async () => {
  const seen: string[] = []
  const f = await bots(async (req) => {
    const input = JSON.parse(req.input)
    seen.push(input.goal)
    if (!input.tasks.length) {
      const row = (await req.invoke!(work, 'd1')) as Job
      assert.equal(((await req.invoke!(work, 'again')) as Job).id, row.id)
      await assert.rejects(req.invoke!({ ...work, key: 'other', workspace: 'elsewhere' }, 'b'), /revoked/)
      await assert.rejects(req.invoke!({ ...work, key: 'other', roleId: 'develop' }, 'c'), /revoked/)
      return 'Waiting'
    }
    assert.equal(input.tasks[0].result, 'answer')
    await req.invoke!({ action: 'accept', id: input.tasks[0].id }, 'ok')
    await req.invoke!({ action: 'skill', id: input.tasks[0].id, text: 'Verify', title: 'Test' }, 'skill')
    return 'Delivered'
  })
  await f.command('send')
  await flushTeam()
  assert.equal(f.room().active?.state, 'waiting')
  assert.equal(f.sent.length, 1)
  const j = f.e.state.jobs[0]!
  f.e.observe(j.id, turn(j.message!), true)
  f.team.tick()
  f.team.tick()
  await flushTeam()
  assert.deepEqual(seen, ['Proceed', 'Proceed'])
  assert.equal(f.room().active?.state, 'done')
  assert.equal(f.e.row(j.id).status, 'done')
  assert.equal(f.room().messages.filter((m) => m.task === j.id).length, 1)
  assert.equal(f.e.state.notes[0]?.active, false)
  assert.equal(f.room().messages.at(-1)?.body, 'Delivered')
})
test('room members can confer but cannot view private chats, enter other rooms or dispatch from scheduled reports', async () => {
  const prompts: string[] = []
  const f = await bots(async (req) => {
    prompts.push(req.input)
    if (!req.invoke) return 'Independent view'
    if (JSON.parse(req.input).briefingOnly) {
      await assert.rejects(req.invoke(work, 'd1'), /revoked/)
      return 'Brief'
    }
    if (JSON.parse(req.input).goal === 'Private') {
      await req.invoke({ action: 'remember', text: 'Private memo' }, 'm')
    }
    return 'Done'
  })
  await f.command('send', { text: 'Private' })
  await flushTeam()
  const memo = f.room().notes[0]!
  assert(!memo.active)
  await f.command('memo', { ...memo, active: true })
  await f.team.command({ ...f.spec, title: 'Group' })
  await f.command('send', { text: '@all thoughts?' })
  await flushTeam()
  assert.equal(prompts.length, 3)
  assert(prompts.slice(1).every((x) => !x.includes('Private')))
  assert(f.room().messages.some((m) => m.body === 'Independent view'))
  await f.command('alarm', { minutes: 1, every: 2, actor: 'office', text: 'Scheduled' })
  const due = f.team.view().alarms[0]!.due
  f.team.tick(due + 300000)
  f.team.tick(due + 300000)
  await flushTeam()
  assert.equal(prompts.length, 4)
  assert.equal(f.sent.length, 0)
  assert.equal(f.room().messages.at(-1)?.body, 'Brief')
  assert(f.team.view().alarms[0]!.due > due + 300000)
})
test('restart, cancellation and workspace revocation never replay an uncertain model request', async () => {
  let complete!: (s: string) => void
  const f = await bots(
    () =>
      new Promise((resolve) => {
        complete = resolve
      })
  )
  await f.command('send')
  await flushTeam()
  await assert.rejects(f.command('send'), /busy/)
  f.team.dispose()
  const restored = new Team(f.e, async () => {
    throw Error('Do not replay')
  })
  restored.resume()
  assert.equal(restored.view().rooms[0]!.active?.state, 'interrupted')
  complete('late response')
  await flushTeam()
  assert(!restored.view().rooms[0]!.messages.some((m) => m.body === 'late response'))
  f.spaces[0]!.root = '/changed'
  assert.equal(restored.view().rooms.length, 0)
  assert(!('team' in view(f.e)))
})
test('model routing, Unicode mentions and scoped source reads preserve explicit authorization', async () => {
  const best = { provider: 'a', model: 'quality' },
    light = { provider: 'b', model: 'lite' }
  const pool = [best, light]
  const quote = (r: typeof best) => ({ input: r === best ? 5 : 0, output: 0, stale: false })
  assert.equal(chooseRoute(pool, 'economy', false, quote), light)
  assert.equal(chooseRoute(pool, 'balanced', true, quote), best)
  assert.equal(
    chooseRoute(pool, 'economy', false, () => undefined),
    best
  )
  assert.deepEqual(
    crewTargets('me@test.com @Ａ @Bob', { members: ['a', 'b'] }, [
      { name: 'a', id: 'a' },
      { name: 'bob', id: 'b' },
    ]),
    ['a', 'b']
  )
  const reads: string[] = []
  const f = await bots(
    async (req) => {
      for (const channel of ['github', 'web']) {
        try {
          await req.invoke!({ action: 'read_source', channel, operation: 'x' }, '1')
        } catch {}
      }
      return 'Report'
    },
    {},
    {
      async identify() {
        return 'private-identity'
      },
      async read(kind, id) {
        assert.equal(id, 'private-identity')
        reads.push(kind)
      },
    }
  )
  await f.command('source', { channel: 'github', enable: true })
  assert(!JSON.stringify(f.team.view()).includes('private-identity'))
  await f.command('send')
  await flushTeam()
  assert.deepEqual(reads, ['github'])
  await f.command('source', { channel: 'github', enable: false })
  await f.command('send')
  await flushTeam()
  assert.deepEqual(reads, ['github'])
})
test('CoBot sources reject non-read operations, private literal URLs and invalid document identifiers', async () => {
  let calls = 0
  const web = await crewWebTools(
    {
      get: () => ({
        fetch: () => {
          calls++
        },
      }),
    },
    'test',
    new AbortController().signal,
    () => {}
  )
  const result = await web.web_fetch!.run({ url: 'https://127.0.0.1/test' })
  assert.deepEqual(result, { error: 'invalid_input' })
  for (const op of ['write', 'send', 'doc'])
    await assert.rejects(
      feishuRead(op, { token: 'invalid/path' }, async () => {
        calls++
      })
    )
  assert.equal(calls, 0)
})

import { combine } from '../packages/collaboration/integration.ts'
import { transcript } from '../packages/collaboration/execution.ts'
test('integration combines two reviewed heads in a third checkout only and requires commit-specific verification', async (t) => {
  const tmp = mkdtempSync(join(tmpdir(), 'ov-branches-'))
  t.after(() => rmSync(tmp, { recursive: true, force: true }))
  const root = join(tmp, 'root')
  await git(tmp, 'init', '-b', 'main', root)
  const commit = (path: string) =>
    git(
      path,
      '-c',
      'user.name=Test',
      '-c',
      'user.email=u@example.invalid',
      '-c',
      'commit.gpgsign=false',
      'commit',
      '--allow-empty',
      '-m',
      'fixture'
    )
  await commit(root)
  const base = await checkout(root)
  const board = fresh()
  const branch = async (name: string) => {
    const path = join(root, '.agents', 'worktrees', name)
    await git(root, 'worktree', 'add', '-b', name, path, base.base)
    const job = create(board, { ...space, root }, request)
    job.tree = { ...base, path, branch: name }
    job.status = 'done'
    if (name !== 'candidate') {
      writeFileSync(join(path, name), name)
      await git(path, 'add', name)
      await commit(path)
      job.acceptedHead = (await checkout(path)).base
    }
    return job
  }
  const first = await branch('one'),
    second = await branch('two'),
    candidate = await branch('candidate')
  candidate.combine = [first.id, second.id]
  const wrong = { ...first, acceptedHead: base.base }
  await assert.rejects(
    combine(candidate, [wrong, second], () => {}),
    /changed/
  )
  candidate.heads = await combine(candidate, [first, second], () => {})
  assert.equal((await checkout(root)).base, base.base)
  const path = candidate.tree!.path
  for (const name of ['one', 'two']) assert.equal(readFileSync(join(path, name), 'utf8'), name)
  assert.equal((await inspect(candidate)).reason, 'untested')
  const head = (await checkout(path)).base
  candidate.result = 'COBOT_TEST passed ' + head
  candidate.actions = ['read']
  assert.equal((await inspect(candidate)).reason, 'untested')
  candidate.actions = ['bash']
  assert((await inspect(candidate)).canMerge)
  writeFileSync(join(root, '.agents', 'local'), 'untracked')
  assert.equal((await inspect(candidate)).reason, 'dirty')
  rmSync(join(root, '.agents', 'local'))
  await commit(path)
  assert.equal((await inspect(candidate)).reason, 'untested')
})
test('draft dispatch wakes after user approval, captures evidence and new thread keeps only opted-in memory', async () => {
  const inputs: any[] = []
  const f = await bots(
    async (req) => {
      const q = JSON.parse(req.input)
      inputs.push(q)
      if (q.goal === 'Proceed' && !q.tasks.length) await req.invoke!(work, 'draft')
      return 'Report'
    },
    { automatic: false }
  )
  await f.command('send')
  await flushTeam()
  f.team.tick()
  assert.equal(f.sent.length, 0)
  assert.equal(inputs.length, 1)
  const draft = f.e.state.jobs[0]!
  await action(f.e, { action: 'queue', ...stamp(draft) })
  await flushTeam()
  f.e.observe(draft.id, turn(f.sent[0]!), true)
  f.team.tick()
  await flushTeam()
  assert.equal(inputs.at(-1).tasks[0].result, 'answer')
  await action(f.e, { action: 'accept', ...stamp(f.e.row(draft.id)) })
  f.team.tick()
  await flushTeam()
  assert.equal(f.room().active!.state, 'done')
  await f.command('clear')
  assert.equal(f.room().messages.length, 0)
  await f.command('send', { text: 'Recall' })
  await flushTeam()
  assert.match(inputs.at(-1).priorDecisions[0].summary, /answer/)
  assert(!JSON.stringify(inputs.at(-1).history).includes('Proceed'))
})
test('handoff keeps human corrections and excludes host reminders, tool results, principals and replaced content', () => {
  const invisible = record(
    'user/message',
    { source: { kind: 'user', principal: 'remote' }, content: [{ type: 'text', text: 'remote' }] },
    12
  )
  const s = transcript([
    ...turn('a'),
    { ...user('n', 'obsolete', 10), surfaceOp: {} } as unknown as SessionEvent,
    invisible,
    user('b', 'correction', 13),
  ])
  assert.match(s, /correction/)
  assert.match(s, /request/)
  assert.doesNotMatch(s, /obsolete|private reminder|remote/)
})
test('only host admitted image references go into the selected turn and never into RPC snapshots', async () => {
  const turns: any[] = []
  const f = await bots(
    async (req) => {
      turns.push(req.images)
      return 'done'
    },
    {},
    {
      async identify() {
        return undefined
      },
      async read() {},
      async images(uploads) {
        assert.deepEqual(uploads, ['fake-upload'])
        return [
          {
            type: 'image',
            attachment: {
              attachmentId: 'local-ref' as import('@deepseek-ai/dsh-llm').ImageBlock['attachment']['attachmentId'],
              mediaType: 'image/png',
              width: 20,
              height: 20,
              bytes: 5,
            },
          },
        ]
      },
    }
  )
  await f.command('send', { images: ['fake-upload'] })
  await flushTeam()
  assert.equal(turns[0][0].attachment.attachmentId, 'local-ref')
  assert(!JSON.stringify(f.team.view()).includes('local-ref'))
  await f.command('send')
  await flushTeam()
  assert.equal(turns[1], undefined)
})

import { botModel } from '../packages/collaboration/bot-model.ts'
test('assistant tool replay rejects a repeated call id before executing its side effects again', async () => {
  let writes = 0,
    calls = 0
  const model = botModel(
    {
      prepareCall: async () => ({
        config: { provider: 'fake', model: 'test' },
        async *stream() {
          calls++
          yield { type: 'tool-call-delta', index: 0, id: 'same', name: 'openvulcan_team', argumentsDelta: '{}' }
          yield { type: 'finish', reason: { kind: 'tool-calls' } }
        },
      }),
    } as unknown as Parameters<typeof botModel>[0],
    () => {}
  )
  await assert.rejects(
    model({
      route: { provider: 'fake', model: 'test' },
      system: 'test',
      input: '{}',
      signal: new AbortController().signal,
      check() {},
      tools: [{ name: 'openvulcan_team', description: 'test', parameters: { type: 'object' } }],
      invoke: async () => ++writes,
    }),
    /turn/
  )
  assert.equal(calls, 2)
  assert.equal(writes, 1)
})
test('team proposals are atomic, require confirmation and never copy private history, grants or dispatch authority', async () => {
  const f = await bots(async (req) => {
    const proposal = {
      action: 'form_team',
      title: 'Pair',
      params: {
        members: [
          { name: 'Ada', instruction: 'Design' },
          { name: 'Tess', instruction: 'Review' },
        ],
      },
    }
    await assert.rejects(
      req.invoke!({ ...proposal, params: { members: [{ name: 'Ｄevelopment', instruction: 'Name' }] } }, 'dup'),
      /duplicate/
    )
    await req.invoke!(proposal, 'team')
    return 'proposed'
  })
  const n = f.e.state.roles.length
  await f.command('send')
  await flushTeam()
  assert.equal(f.e.state.roles.length, n)
  assert.equal(f.room().proposal?.members.length, 2)
  const r = f.room()
  await f.command('adopt')
  assert.equal(f.e.state.roles.length, n + 2)
  assert.equal(f.room().members.length, 2)
  assert(f.room().members.every((id) => f.e.state.roles.find((x) => x.id === id)?.review))
  assert.deepEqual(f.room().messages, [])
  assert.deepEqual(f.room().channels, [])
  assert.equal(f.room().automatic, false)
  await assert.rejects(f.team.command({ op: 'adopt', room: r.id, revision: r.revision }), /changed/)
  assert.equal(f.e.state.roles.length, n + 2)
})
test('private preferences are model-specific, never shared with groups, scheduled briefings or other assistants', async () => {
  const inputs: string[] = []
  const f = await bots(
    async (req) => {
      inputs.push(req.input)
      return JSON.parse(req.input).personalPreferences ?? 'ok'
    },
    { members: ['develop'] }
  )
  await f.command('personal', { route: { provider: 'fake', model: 'test' }, text: 'private fixture' })
  await f.command('send')
  await flushTeam()
  assert(inputs[0]!.includes('private fixture'))
  await f.command('alarm', { minutes: 1, every: 0, text: 'brief' })
  f.team.tick(Date.now() + 70000)
  await flushTeam()
  await f.team.command({ ...f.spec, members: ['office', 'develop'] })
  await f.command('send')
  await flushTeam()
  assert.equal(inputs.length, 3)
  assert(inputs.slice(1).every((text) => !text.includes('private fixture')))
  assert.equal(f.room().personal, undefined)
})
test('pause interrupts only the lead, no duplicate execution and task stop still cancels the worker', async () => {
  const f = await bots(async (req) => {
    await req.invoke!(work, 'dispatch')
    await new Promise((resolve) => req.signal.addEventListener('abort', resolve, { once: true }))
    return 'late'
  })
  await f.command('send')
  await flushTeam()
  const j = f.e.state.jobs[0]!
  f.events.push(...turn(j.message!).slice(0, 4))
  await f.command('pauseReply')
  await flushTeam()
  assert.equal(f.room().active?.state, 'interrupted')
  assert.equal(f.e.row(j.id).status, 'running')
  assert.equal(f.cancelled.length, 0)
  await f.command('stop')
  assert.deepEqual(f.cancelled, [j.session])
  assert.equal(f.sent.length, 1)
  assert(!f.room().messages.some((m) => m.body === 'late'))
})
test('source revocation removes its prior replies from model history and recall, including after reauthorization', async () => {
  const trace: string[] = []
  const f = await bots(
    async (req) => {
      if (!trace.length) {
        trace.push(req.input)
        await req.invoke!({ action: 'read_source', channel: 'github' }, 'src')
        return 'externalData'
      }
      trace.push(req.input, JSON.stringify(await req.invoke!({ action: 'recall', text: 'externalData' }, 'recall')))
      return 'clear'
    },
    {},
    { identify: async () => 'owner', read: async () => ({}) }
  )
  await f.command('source', { channel: 'github', enable: true })
  await f.command('send')
  await flushTeam()
  await f.command('source', { channel: 'github', enable: false })
  await f.command('source', { channel: 'github', enable: true })
  await f.command('send')
  await flushTeam()
  assert.equal(trace.length, 3)
  assert(!trace.some((t) => t.includes('externalData')))
  assert(f.room().messages.some((m) => m.body === 'externalData'))
})
test('new goals can explicitly continue an accepted worker only while the receipt belongs to this thread', async () => {
  const f = await bots(async (req) => {
    const input = JSON.parse(req.input)
    if (input.attachedTask)
      await req.invoke!({ action: 'continue', id: input.attachedTask.id, text: 'Verify more', key: 'more' }, 'more')
    else if (!input.tasks.length) await req.invoke!(work, 'first')
    else await req.invoke!({ action: 'accept', id: input.tasks[0].id }, 'ok')
    return 'ready'
  })
  await f.command('send')
  await flushTeam()
  const j = f.e.state.jobs[0]!
  f.events.push(...turn(j.message!))
  f.agents.get(j.session!)!.status = 'idle'
  f.e.observe(j.id, f.events, true)
  f.team.tick()
  await flushTeam()
  assert.equal(f.e.row(j.id).status, 'done')
  await f.command('send', { previousTask: j.id })
  await flushTeam()
  assert.equal(f.sent.length, 2)
  assert.equal(f.e.state.jobs.find((x) => x.parent === j.id)?.session, j.session)
  await f.team.command(f.spec)
  await assert.rejects(f.command('send', { previousTask: j.id }), /revoked/)
})
test('a revoked room workspace blocks queued work even when the individual assignment target still exists', async () => {
  const f = await bots(async (req) => {
    await req.invoke!(work, 'first')
    await req.invoke!({ ...work, key: 'later' }, 'later')
    return 'waiting'
  })
  const second = { ...space, id: 'second', root: '/other' }
  f.spaces.push(second)
  await f.team.command({ ...f.spec, targets: [space, second] })
  await f.command('send')
  await flushTeam()
  const first = f.e.state.jobs.find((j) => j.key === 'test')!
  assert.equal(f.sent.length, 1)
  f.spaces.pop()
  f.e.observe(first.id, turn(first.message!), true)
  await flushTeam()
  assert.equal(f.sent.length, 1)
  assert.equal(f.e.state.jobs.find((j) => j.key === 'later')?.issue, 'revoked')
})
test('alarms remain proposals until confirmation, changed profiles never spend, missed intervals coalesce', async () => {
  let count = 0
  const f = await bots(async (req) => {
    count++
    await req.invoke!({ action: 'remind', actor: 'office', text: 'morning', minutes: 2, every: 30 }, 'timer')
    return 'pending'
  })
  await f.command('send')
  await flushTeam()
  assert.deepEqual(f.team.view().alarms, [])
  await f.command('alarm', { ...f.room().suggestion, suggestion: true })
  assert.equal(f.team.view().alarms.length, 1)
  f.e.db.update((s) => {
    s.roles.find((x) => x.id === 'office')!.route!.provider = 'newAccount'
  })
  f.team.tick(Date.now() + 7200000)
  await flushTeam()
  assert.equal(count, 1)
  assert.equal(f.team.view().alarms.length, 0)
  assert.equal(f.room().messages.at(-1)?.kind, 'notice')
})

test('large receipts must cross a model request before acceptance, including parallel status and accept', async () => {
  const f = await bots(async (req) => {
    const task = JSON.parse(req.input).tasks[0]
    if (!task) await req.invoke!(work, 'worker')
    else {
      assert.equal(task.truncated, true)
      const accept = { action: 'accept', id: task.id }
      await assert.rejects(req.invoke!(accept, 'early'), /changed/)
      const full = (await req.invoke!({ action: 'status', id: task.id }, 'read')) as Job
      assert(full.result!.length > task.result.length)
      await assert.rejects(req.invoke!(accept, 'parallel'), /changed/)
      req.replayed!('read')
      await req.invoke!(accept, 'later')
    }
    return 'ok'
  })
  await f.command('send')
  await flushTeam()
  const j = f.e.state.jobs[0]!
  f.e.observe(j.id, [...turn(j.message!).slice(0, -2), reply('批'.repeat(2900), 5), end], true)
  f.team.tick()
  await flushTeam()
  assert.equal(f.e.row(j.id).status, 'done')
  assert.equal(f.room().active?.state, 'done')
})

for (const status of ['review','failed'] as const) {
  test('assistant does not silently finalize or indefinitely wait on unhandled '+status, async () => {
    let attempts = 0
    const f = await bots(async req => {
      attempts++
      if (!JSON.parse(req.input).tasks.length) {
        await req.invoke!(work, 'dispatch')
        assert.equal(req.needsDecision?.(), false)
      } else assert.equal(req.needsDecision?.(), true)
      return 'No decision'
    })
    await f.command('send')
    await flushTeam()
    const job = f.e.state.jobs[0]!
    f.e.observe(job.id, status === 'review' ? turn(job.message!) : [end], true)
    f.team.tick()
    await flushTeam()
    f.team.tick()
    await flushTeam()
    assert.equal(f.e.row(job.id).status, status)
    assert.equal(f.room().active?.state, 'blocked')
    assert.equal(f.room().active?.signal, 'noDecision')
    assert.equal(attempts, 2)
  })
}
test('assistant asks for a worker decision at most once and keeps initial reply in context', async () => {
  const sizes: number[] = []
  const model = botModel({
    prepareCall: async () => ({
      config:{provider:'fake',model:'test'},
      async *stream({messages}: {messages: unknown[]}) {
        sizes.push(messages.length)
        yield {type:'text-delta',text:'Waiting'}
        yield {type:'finish',reason:{kind:'stop'}}
      }
    })
  } as unknown as Parameters<typeof botModel>[0], () => {})
  await model({route:{provider:'fake',model:'test'},system:'test',input:'{}',signal:new AbortController().signal,check(){},needsDecision:()=>true})
  assert.deepEqual(sizes,[1,3])
})

function directoryFixture() {
  const route = { provider: 'fake', model: 'test' }
  const bots = ['cobot', 'helper', 'other'].map(id => ({
    id, name: id, instruction: id + ' instructions', route,
    targets: [{id: space.id, root: space.root}],
  }))
  return { bots, groups: [{id: 'group', name: 'Room', goal: 'Group objective', members: ['cobot','helper']}] }
}

test('linked profiles survive reload without storing another Bot, overriding identity or rebinding by name', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'ov-profiles-'))
  const file = join(dir, 'board.sqlite')
  const source = directoryFixture()
  const live = () => source
  const db = new Ledger(file, live)
  const f = fixture(db)
  const id = botRole('helper')
  const previous = db.state.roles.find(r=>r.id===id)!
  assert.equal(db.state.roles.length, source.bots.length)
  assert.equal(db.revision, 0)
  const value = {...previous, review:true, name:'spoofed', instruction:'spoofed', route:{provider:'bad',model:'bad'},steps:8,tools:['read']}
  await action(f.e, {action:'profile', previous, value})
  const current = db.state.roles.find(r=>r.id===id)!
  assert.deepEqual(current, {...previous, review:true, steps:8, tools:['read']})
  await assert.rejects(action(f.e, {action:'profile', previous, value}), /changed/)
  await assert.rejects(action(f.e, {action:'role', previous:current, value}), /role/)
  await assert.rejects(action(f.e, {action:'removeRole', id}), /role/)
  await assert.rejects(action(f.e, {action:'profile', previous:current, value:{...value,tools:['write']}}))
  const job = await f.dispatch({roleId:id})
  assert.equal(job.status, 'running')
  const member = source.bots.find(b=>b.id==='helper')!
  member.name = 'Renamed'
  member.route = {provider:'other',model:'new'}
  assert.deepEqual(db.state.roles.find(r=>r.id===id)?.route, member.route)
  assert.deepEqual(f.e.row(job.id).policy, current)
  // The live member still has a route, but the in-flight job uses the original account.
  Object.assign(source, { ceiling: [member.route] })
  assert.throws(() => f.e.verify(f.e.row(job.id)), /route/)
  Object.assign(source, { ceiling: undefined })
  member.targets = []
  assert.match(f.e.guard(f.agents.get(job.session!)!, 'read')!, /unavailable/)
  f.e.dispose()
  const raw = new Ledger(file)
  assert.equal(raw.state.roles.length,0)
  assert.equal(raw.state.directory,undefined)
  assert.deepEqual(Object.keys(raw.state.profiles![id]!).sort(), ['cost','parallel','review','skills','steps','tokens','tools'])
  raw.close()
  const reopened = new Ledger(file,live)
  t.after(()=>{reopened.close();rmSync(dir,{recursive:true,force:true})})
  assert.equal(reopened.state.roles.find(r=>r.id===id)?.steps,8)
  member.id = 'replacement'
  assert.equal(reopened.state.roles.find(r=>r.id===botRole(member.id))?.steps,emptyRole.steps)
  assert.equal(reopened.state.roles.some(r=>r.id===id),false)
  assert.deepEqual(reopened.state.jobs.find(j=>j.id===job.id)?.policy,current)
})

test('adopting the live Bot directory preserves legacy sessions, roles and workflow history by ID', async t=>{
  const dir = mkdtempSync(join(tmpdir(), 'ov-previous-'))
  const file = join(dir,'board.sqlite')
  const old = new Ledger(file)
  old.update(s=>{
    const reviewer = s.roles.find(r=>r.id==='review')!
    reviewer.name = 'helper'
    reviewer.route = {provider:'fake',model:'test'}
    const j = create(s,space,request)
    queue(s,j)
    Object.assign(j,{status:'done',session:'first',end:8,result:'accepted',route:reviewer.route})
    s.team={rooms:[{id:'old',title:'Earlier project',created:1,revision:2,targets:[space],members:['review'],
      workers:['review'],pool:[],rounds:4,assignments:4,automatic:true,memory:false,preference:'balanced',
      messages:[],notes:[],grants:{}}],alarms:[]}
  })
  const snapshot = JSON.parse(JSON.stringify(old.state))
  const revision = old.revision
  old.close()
  const db = new Ledger(file, directoryFixture)
  const f=fixture(db)
  t.after(()=>{f.e.dispose();rmSync(dir,{recursive:true,force:true})})
  assert.equal(db.revision,revision)
  assert.deepEqual(db.state.jobs,snapshot.jobs)
  assert.deepEqual(db.state.team,snapshot.team)
  assert.deepEqual(db.state.roles.filter(r=>!isBotRole(r.id)),snapshot.roles)
  const j = db.state.jobs[0]!
  db.update(s=>continueJob(s,s.jobs[0]!,'Again'))
  const follow = db.state.jobs.find(row=>row.parent===j.id)!
  assert.equal(follow.session,j.session)
  assert.equal(follow.roleId,'review')
  assert.deepEqual(follow.policy,j.policy)
  const team = new Team(f.e,async()=> 'ok')
  t.after(()=>team.dispose())
  assert.equal(team.view().rooms.find(r=>r.id==='old')?.members[0],'review')
})

test('advanced group workflows enforce exact membership, shared grants and live revocation during dispatch', async t=>{
  const source=directoryFixture()
  const f=fixture(new Ledger(':memory:',()=>source))
  const actor=botRole('cobot'), worker=botRole('helper'), outsider=botRole('other')
  const team=new Team(f.e,async req=>{
    assert.equal(JSON.parse(req.input).groupGoal,source.groups[0]!.goal)
    await assert.rejects(req.invoke!({...work,roleId:outsider},'bad'),/revoked/)
    await req.invoke!({...work,roleId:worker},'ok')
    return 'Waiting'
  })
  t.after(()=>{team.dispose();f.e.dispose()})
  const spec={op:'create',crewId:'group',title:'Check',members:[actor,worker],workers:[worker],pool:[],targets:[space],
    rounds:3,assignments:3,memory:false,preference:'balanced',automatic:true}
  for (const bypass of [{members:[actor]},{workers:[outsider]},{pool:[outsider]},{crewId:undefined},{crewId:'other'}])
    await assert.rejects(team.command({...spec,...bypass}),/revoked/)
  const helper=source.bots.find(b=>b.id==='helper')!
  const targets=helper.targets
  helper.targets=[]
  await assert.rejects(team.command(spec),/revoked/)
  await assert.rejects(f.draft({roleId:worker}),/revoked/)
  helper.targets=targets
  await team.command(spec)
  const r = team.view().rooms[0]!
  const input = {op:'send',room:r.id,actor,revision:r.revision,text:'Run'}
  source.groups[0]!.members=['cobot','other']
  await assert.rejects(team.command(input),/revoked/)
  source.groups[0]!.members=['cobot','helper']
  await team.command(input)
  await flushTeam()
  assert.equal(f.sent.length,1)
  const job=f.e.state.jobs[0]!
  assert.equal(job.roleId,worker)
  assert.equal(job.room,r.id)
  const prior: Job = {...job, status:'done', result:'Done', end:3}
  source.groups[0]!.members=['helper','other']
  assert.throws(()=>continueJob({...f.e.state, jobs:[prior]},prior,'Again'),/revoked/)
  source.groups[0]!.members=['cobot','helper']
  helper.targets=[{id:'w',root:'/different'}]
  assert.throws(()=>f.e.verify(job),/revoked/)
  assert.equal(team.view().rooms[0]!.messages.length>0,true)
})

test('a linked draft requires confirmation of its live model and permits cancellation after a grant is removed',async t=>{
  const source=directoryFixture()
  const f=fixture(new Ledger(':memory:',()=>source))
  t.after(()=>f.e.dispose())
  const id=botRole('helper')
  const job=await f.draft({roleId:id})
  const previous=f.e.state.roles.find(r=>r.id===id)!
  const helper=source.bots.find(b=>b.id==='helper')!
  const original=helper.route
  helper.route={provider:'other',model:'new'}
  await assert.rejects(action(f.e,{action:'queue',...stamp(job),previous}),/changed/)
  assert.equal(f.e.row(job.id).status,'draft')
  helper.route=original
  await action(f.e,{action:'queue',...stamp(job),previous})
  await flushTeam()
  helper.targets=[]
  await action(f.e,{action:'stop',...stamp(f.e.row(job.id))})
  assert.ok(['stopping','cancelled'].includes(f.e.row(job.id).status))
})

test('Bot model pools are opt-in and never change the stored chat model',async t=>{
  for(const allowPool of [false,true]){
    const source=directoryFixture()
    const helper=source.bots.find(b=>b.id==='helper')!
    helper.route={provider:'fake',model:'pinned'}
    const f=fixture(new Ledger(':memory:',()=>source))
    const actor=botRole('cobot'),worker=botRole('helper')
    const previous=f.e.state.roles.find(r=>r.id===worker)!
    await action(f.e,{action:'profile',previous,value:{...previous,allowPool}})
    const team=new Team(f.e,async req=>{
      await req.invoke!({...work,roleId:worker},'worker')
      return 'wait'
    })
    t.after(()=>{team.dispose();f.e.dispose()})
    await team.command({op:'create',crewId:'group',title:'Room',members:[actor,worker],workers:[worker],pool:[actor],
      targets:[space],rounds:3,assignments:3,memory:false,preference:'quality',automatic:true})
    const r=team.view().rooms[0]!
    await team.command({op:'send',room:r.id,actor,revision:r.revision,text:'Run'})
    await flushTeam()
    assert.equal(f.e.state.jobs[0]?.policy?.route?.model,allowPool?'test':'pinned')
    assert.equal(f.e.state.roles.find(x=>x.id===worker)?.route?.model,'pinned')
  }
})
