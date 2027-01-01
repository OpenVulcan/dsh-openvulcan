import { allowsCall } from './tool-access.ts'
import { advisorPrompt, leadPrompt, pass } from './assistant/core/bot-prompts.ts'
import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import {
  check,
  clean,
  continueJob,
  create,
  field,
  find,
  role,
  learn,
  list,
  number,
  object,
  Rejected,
  touch,
  type Input,
} from './board.ts'
import {
  canRunRoom,
  emptyRole,
  limits,
  working,
  type Board,
  type Job,
  type Meter,
  type Role,
  type Workspace,
} from './contracts.ts'
import { botLimits, type Model } from './bot-model.ts'
import { quoteModel, routeQuotes } from './execution.ts'
import type { Engine } from './engine.ts'
import {
  caps,
  type ChatLine,
  type Channel,
  type Goal,
  type Room,
  type TeamData,
  type TeamView,
} from './team-types.ts'
import { crewTargets } from './cobot/cobot-crew-chat.ts'
import { searchExcerpt, excerpt } from './cobot/material.ts'
import { instructions, type Channels } from './channels.ts'
import { chooseRoute } from './routing.ts'
import { inspect } from './integration.ts'

const actions = [
  'list',
  'plan',
  'form_team',
  'delegate',
  'continue',
  'accept',
  'stop',
  'status',
  'consult',
  'remind',
  'remember',
  'recall',
  'read_skill',
  'read_source',
  'skill',
  'inspect',
  'finish',
  'block',
]
const proposalHelp = 'form_team(title,params={members:[{name,instruction}]}) proposes new assistants with your model in a separate owner-approved conversation. '
const tool = {
  name: 'openvulcan_team',
  description:
    'Coordinate the current goal. ' + proposalHelp + 'For a user-attached prior task, use continue(id,key,text) to resume its original worker. plan(text) records your plan. delegate(key,workspace,roleId,title,text,depends?,isolated?,complex?,combine?) starts one worker. To integrate approved changes, use combine=true and isolated=true with at least two accepted same-workspace worktree task IDs as depends and a test-capable writer. This creates an isolated test candidate only. Set complex for demanding reasoning or high-risk work. read_skill(id) loads an approved project skill. Use a stable unique key per assignment. depends is an array of existing task IDs. status(id) reads the full receipt. If truncated, read it with status in a separate model step before accepting. inspect(id) reads a completed Git worktree diff. accept(id) approves evidence for dependency scheduling only. continue(id,key,text) asks the same worker to correct its last result. stop(id) cancels an assignment. consult(actor,text) asks a room member. remind(text,minutes,every?,actor?) proposes a reminder or paid read-only briefing for owner confirmation. every is a repeat interval in minutes, actor is only for briefings. remember(text) proposes a memory. recall(text) searches room history. skill(id,title,text) drafts reusable instructions after success. finish(text) summarizes verified work. block(text) asks the owner for help. Never merge or publish.',
  parameters: {
    type: 'object',
    required: ['action'],
    additionalProperties: false,
    properties: {
      action: { type: 'string', enum: actions },
      minutes: { type: 'integer' },
      every: { type: 'integer' },
      params: { type: 'object', additionalProperties: true },
      ...Object.fromEntries(
        ['operation', 'channel', 'text', 'title', 'workspace', 'roleId', 'actor', 'key', 'id'].map((k) => [
          k,
          { type: 'string' },
        ])
      ),
      combine: { type: 'boolean' },
      complex: { type: 'boolean' },
      isolated: { type: 'boolean' },
      depends: { type: 'array', items: { type: 'string' } },
    },
  },
}
const initial = (): TeamData => ({ rooms: [], alarms: [] })
function team(s: Board) {
  return (s.team ??= initial())
}
function get(s: Board, id: unknown) {
  const room = s.team?.rooms.find((r) => r.id === id)
  check(room, 'missing')
  return room
}
function line(r: Room, kind: ChatLine['kind'], body: string, extra: Partial<ChatLine> = {}) {
  const l = { id: randomUUID(), time: Date.now(), kind, body: clean(body, botLimits.output), ...extra }
  r.messages.push(l)
  let chars = 0
  for (let i = r.messages.length - 1; i >= 0; i--) {
    chars += r.messages[i]!.body.length
    if (chars > caps.roomChars || r.messages.length - i > caps.history) {
      r.messages.splice(0, i + 1)
      break
    }
  }
  r.revision++
  return l
}
const taskKey = (j: Job) => [j.id, j.status, j.end ?? '', j.issue ?? ''].join(':')
const completed = (j: Job) => !working(j.status) && j.status !== 'waiting'
const changedReport = (j: Job) => completed(j) && j.report !== taskKey(j) && (j.status !== 'draft' || !!j.issue)
const waitingFor = (j: Job) =>
  working(j.status) ||
  j.status === 'waiting' ||
  j.status === 'draft' ||
  j.status === 'review' ||
  j.status === 'uncertain'
// A new report or live worker gets its normal wake-up. Text alone cannot settle a failed task.
function missingDecision(tasks: Job[], automatic: boolean) {
  if (tasks.some((job) => changedReport(job) || working(job.status))) return false
  return tasks.some((job) =>
    (automatic && job.status === 'review') ||
    (['failed', 'cancelled'].includes(job.status) && !tasks.some((child) => child.parent === job.id))
  )
}
const ongoing = (g?: Goal) => g?.state === 'running' || g?.state === 'waiting'
const meter = (): Meter => ({ requests: 0, total: 0, cost: 0, unknown: 0 })
function permitted(r: Room, spaces: Workspace[]) {
  return r.targets.every((t) => spaces.some((w) => w.id === t.id && w.root === t.root))
}
function group(s: Board, r: Room, g: Goal) {
  const rows = g.taskIds.map((id) => find(s, id))
  check(
    rows.every(
      (j) => j.room === r.id && j.goal === g.id && r.targets.some((w) => j.workspace === w.id && j.root === w.root)
    ),
    'revoked'
  )
  return rows
}
function snapshot(s: Board, r: Room) {
  check(canRunRoom(s, r), 'revoked')
  return [...new Set([...r.members, ...r.workers, ...r.pool])].map((id) => {
    const role = s.roles.find((x) => x.id === id)
    check(role, 'role')
    return structuredClone(role)
  })
}
function scope(e: Engine, r: Room, g: Goal) {
  check(
    !r.archived && permitted(r, e.host.list()) && isDeepStrictEqual(snapshot(e.state, r), g.roleSnapshots),
    'revoked'
  )
  for (const j of group(e.state, r, g)) e.verify(j)
}
function entry(j: Job) {
  return {
    id: j.id,
    title: j.title,
    status: j.status,
    role: j.roleId,
    workspace: j.workspace,
    depends: j.depends,
    parent: j.parent,
    result: j.result,
    issue: j.issue,
    usage: j.meter,
    worktree: j.tree?.branch,
    acceptedHead: j.acceptedHead,
  }
}
function personal(s: Board, r: Room) {
  if (r.members.length !== 1) return
  const role = s.roles.find((x) => x.id === r.members[0])
  return s.team?.personal?.find((p) => p.actor === role?.id && isDeepStrictEqual(role?.route, p.route))
}
function memory(r: Room) {
  return r.memory
    ? r.notes
        .filter((n) => n.active)
        .slice(0, 12)
        .map((n) => n.text)
    : []
}
export function history(r: Room, personalId?: string) {
  let rest = caps.window as number
  const result = []
  for (const m of [...r.messages].reverse()) {
    if (m.withdrawn || (m.personal && m.personal !== personalId)) continue
    if (rest <= 0) break
    const text = excerpt(m.body, Math.min(rest, caps.snippet)).text.slice(0, rest)
    result.unshift({ from: m.actor ?? m.kind, text, id: m.id })
    rest -= text.length
  }
  return result
}
function validateNames(state: Board, members: { name: string }[]) {
  const names = new Set(state.roles.map((x) => x.name.normalize('NFKC').toLowerCase()))
  for (const m of members) {
    const name = m.name.normalize('NFKC').toLowerCase()
    check(!names.has(name), 'duplicate')
    names.add(name)
  }
}
function roomSpec(input: Input, e: Engine) {
  const members = list(input.members, caps.members),
    workers = list(input.workers, caps.members)
  const pool = list(input.pool ?? [], caps.members)
  const targets = input.targets
  check(input.automatic !== true || workers.length, 'role')
  check(members.length && Array.isArray(targets) && targets.length && targets.length <= caps.targets)
  const spaces = e.host.list()
  const preference = input.preference
  check(preference === 'balanced' || preference === 'economy' || preference === 'quality')
  const roles = e.state.roles
  check(
    [...members, ...pool].every((id) => roles.some((x) => x.id === id && x.route)) &&
      workers.every((id) => roles.some((x) => x.id === id)),
    'role'
  )
  const resolved = targets.map((t) => {
    const o = object(t)
    const space = spaces.find((w) => w.id === o.id && w.root === o.root)
    check(space, 'revoked')
    return { id: space.id, root: space.root }
  })
  check(new Set(resolved.map((t) => t.id)).size === resolved.length)
  const crewId = field(input.crewId, 128, true)
  check(canRunRoom(e.state, { crewId, members, workers, pool, targets: resolved }), 'revoked')
  return {
    ...(crewId && { crewId }),
    title: clean(field(input.title)),
    tags: list(input.tags ?? [], 8).map((t) => clean(field(t, 32), 32)),
    pinned: input.pinned === true,
    members,
    workers,
    pool,
    preference: preference as Room['preference'],
    targets: resolved,
    automatic: input.automatic === true,
    rounds: number(input.rounds, caps.rounds, 1),
    assignments: number(input.assignments, caps.assignments, 1),
    memory: input.memory === true,
  }
}
export class Team {
  private streams = new Map<string, { signal: AbortController; preview: string; progress: string }>()
  private closed = false
  private checking = false
  constructor(
    readonly engine: Engine,
    private model: Model,
    private sources?: Channels
  ) {}
  get state() {
    return this.engine.state
  }
  update<T>(fn: (s: Board) => T) {
    check(!this.closed, 'disabled')
    return this.engine.db.update(fn)
  }
  view(): TeamView {
    const spaces = this.engine.host.list()
    const rooms = (this.state.team?.rooms ?? [])
      .filter((r) => permitted(r, spaces))
      .map((r) => {
        const { roleSnapshots: _, context: __, images: ___, ...active } = r.active ?? {}
        const live = this.streams.get(r.id)
        const { grants, ...room } = r
        return {
          ...room,
          personal: personal(this.state, r),
          channels: Object.keys(grants) as Channel[],
          active: r.active ? (active as Omit<Goal, 'roleSnapshots'>) : undefined,
          preview: live?.preview,
          progress: live?.progress,
        }
      })
    return {
      rooms,
      alarms: (this.state.team?.alarms ?? [])
        .filter((a) => rooms.some((r) => r.id === a.room))
        .map(({ profile: _, ...a }) => a),
    }
  }
  resume() {
    if (!this.state.team) return
    for (const r of this.state.team.rooms) {
      if (r.active?.state === 'running') this.interrupt(r.id, r.active.id, 'delivery')
    }
    this.tick()
  }
  private interrupt(room: string, id: string, why: string) {
    if (this.closed) return
    this.update((s) => {
      const r = get(s, room)
      if (r.active?.id !== id || !ongoing(r.active)) return
      r.active.state = 'interrupted'
      r.active.signal = why
      r.unread = true
      r.revision++
    })
  }
  private begin(
    room: string,
    actor: string,
    text: string,
    readOnly = false,
    options: { previousTask?: string; images?: Goal['images']; context?: string; discuss?: string[] } = {}
  ) {
    const id = randomUUID()
    this.update((s) => {
      const r = get(s, room)
      check(
        !ongoing(r.active) &&
          !r.archived &&
          !this.streams.has(room) &&
          !this.state.jobs.some((j) => j.room === room && (working(j.status) || j.status === 'waiting')),
        'busy'
      )
      check(permitted(r, this.engine.host.list()) && r.members.includes(actor), 'revoked')
      const roles = snapshot(s, r)
      check(roles.find((m) => m.id === actor)?.route, 'route')
      if (options.previousTask) this.priorTask(r, options.previousTask)
      r.active = {
        id,
        question: text,
        actor,
        roleSnapshots: roles,
        rounds: 0,
        calls: 0,
        state: 'running',
        taskIds: [],
        started: Date.now(),
        usage: meter(),
        readOnly,
        ...options,
      }
      r.plan = undefined
      line(r, readOnly ? 'notice' : 'user', text, { goal: id, imageCount: options.images?.length })
    })
    this.launch(room, id)
  }
  private priorTask(room: Room, id: string) {
    const j = this.engine.row(id)
    check(
      j.room === room.id &&
        room.automatic &&
        j.status === 'done' &&
        !j.archived &&
        !j.merged &&
        j.policy &&
        j.session &&
        j.roleId &&
        room.workers.includes(j.roleId) &&
        room.targets.some((t) => t.id === j.workspace && t.root === j.root) &&
        room.messages.some((m) => m.goal === j.goal) &&
        !this.state.jobs.some((x) => x.parent === j.id && x.resumeAfter !== undefined && x.message),
      'revoked'
    )
    this.engine.verify(j)
    const b = this.state.roles.find((b) => b.id === j.roleId)
    check(
      b &&
        isDeepStrictEqual({ ...b, route: j.policy.route }, j.policy) &&
        (!b.route || isDeepStrictEqual(b.route, j.policy.route) ||
          b.allowPool && room.pool.some(id=>isDeepStrictEqual(this.state.roles.find(r=>r.id===id)?.route, j.policy?.route))),
      'changed'
    )
    return j
  }
  private launch(room: string, id: string) {
    if (this.closed || this.streams.has(room)) return
    const stream = { signal: new AbortController(), preview: '', progress: 'thinking' }
    this.streams.set(room, stream)
    void this.run(room, id, stream)
      .catch((error) => {
        if (!this.closed && !stream.signal.signal.aborted)
          this.interrupt(room, id, error instanceof Rejected ? error.message : 'turn')
      })
      .finally(() => {
        this.streams.delete(room)
        this.tick()
      })
      .catch(() => {})
  }
  private checked(room: string, id: string) {
    check(!this.closed, 'disabled')
    const r = get(this.state, room),
      g = r.active
    check(g && g.id === id && g.state === 'running', 'changed')
    scope(this.engine, r, g)
    return { r, g, jobs: group(this.state, r, g) }
  }
  private async run(room: string, id: string, live: { signal: AbortController; preview: string; progress: string }) {
    const signal = live.signal.signal
    const current = () => {
      signal.throwIfAborted()
      return this.checked(room, id)
    }
    const { r, g, jobs } = current()
    check(g.rounds < r.rounds, 'budget')
    const lead = g.roleSnapshots.find((b) => b.id === g.actor)!
    check(lead.route, 'route')
    this.update((s) => {
      const x = get(s, room)
      x.active!.rounds++
      for (const j of group(s, x, x.active!))
        if (changedReport(j)) {
          j.report = taskKey(j)
          line(x, 'receipt', j.title, { goal: id, task: j.id })
        }
    })
    const pricing = await this.engine.host.pricing?.().catch(() => undefined)
    const quote = routeQuotes(this.engine.host.service, pricing)
    const price = quoteModel(this.engine.host.service, pricing)
    const pool = r.pool.map((id) => g.roleSnapshots.find((b) => b.id === id)!.route!)
    const members = g.roleSnapshots.filter((b) => r.members.includes(b.id))
    const workers = g.roleSnapshots.filter((b) => r.workers.includes(b.id))
    const checkLimits = () => {
      const { g } = current()
      const u = g.usage
      check(
        g.calls < lead.steps &&
          (!lead.tokens || (u.total < lead.tokens && u.requests === g.calls)) &&
          (!lead.cost || (!!pricing && !u.unknown && u.cost < lead.cost && u.requests === g.calls)),
        'budget'
      )
    }
    const usage: Parameters<Model>[0]['usage'] = (sample) => {
      if (this.closed) return
      this.update((s) => {
        const x = get(s, room).active
        if (x?.id !== id) return
        x.calls++
        if (!sample) {
          x.usage.unknown++
          return
        }
        x.usage.requests++
        x.usage.total += sample.total
        const cost = price(sample)
        if (cost === undefined) x.usage.unknown++
        else x.usage.cost += cost
      })
    }
    const preferences = !g.readOnly && r.memory ? personal(this.state, r) : undefined
    const peerReplies = new Map<string, string>()
    const consulted = new Map<string, string>()
    const ask = async (role: Role, text: string, discuss = false) => {
      const requestKey = JSON.stringify([role.id, text])
      if (consulted.has(requestKey)) return consulted.get(requestKey)!
      check(role.route, 'route')
      check(!role.cost || !!pricing, 'pricing')
      const guidance = await this.sources?.skills?.(role.skills, signal)
      current()
      const reply = await this.model({
        route: role.route,
        system: advisorPrompt(role.instruction, !!discuss),
        images: discuss ? g.images : undefined,
        input: JSON.stringify({ question: text, guidance, approvedRoomMemory: memory(r), history: history(r) }),
        signal,
        check: checkLimits,
        usage,
      })
      current()
      peerReplies.set(role.id, clean(reply, botLimits.output))
      consulted.set(requestKey, peerReplies.get(role.id)!)
      if (reply.trim() !== pass)
        this.update((s) =>
          line(get(s, room), 'assistant', reply, {
            actor: role.id,
            goal: id,
            route: role.route,
            sources: [
              ...new Set([
                ...r.messages.filter((m) => !m.withdrawn).flatMap((m) => m.sources ?? []),
                ...(get(s, room).active?.sources ?? []),
              ]),
            ],
          })
        )
      return peerReplies.get(role.id)!
    }
    if (g.discuss && g.rounds === 0) {
      for (const peer of members)
        if (peer.id !== lead.id && g.discuss.includes(peer.id)) await ask(peer, g.question, true)
    }
    const selectedSkills = await this.sources?.skills?.(lead.skills, signal)
    const skills = () =>
      this.state.notes.filter(
        (n) => n.skill && n.active && r.targets.some((t) => t.root === n.root && t.id === n.workspace)
      )
    let decision: 'finish' | 'block' | undefined,
      decisionText = ''
    const receiptLimit = Math.min(1200, Math.floor(12000 / Math.max(1, jobs.length)))
    const projected = jobs.map((j) => {
      const part = j.result ? excerpt(j.result, receiptLimit) : undefined
      return { ...entry(j), result: part?.text, truncated: part?.nextOffset !== undefined }
    })
    const seenReceipts = new Set(
      jobs.filter((j) => j.status === 'review' && !projected.find((x) => x.id === j.id)?.truncated).map(taskKey)
    )
    // Parallel tool calls originate in a single response. A status result is visible only on the next request.
    // 同一批调用尚未收到彼此的结果，必须等完整回执进入下一次模型请求后才允许验收。
    const requested = new Map<string, string>()
    const invoke = async (args: Input, callId: string) => {
      const { r, g, jobs } = current()
      const action = field(args.action)
      check(!decision && actions.includes(action))
      check(!g.readOnly || ['read_source', 'recall', 'read_skill'].includes(action), 'revoked')
      live.progress = action
      const body = () => clean(field(args.text, limits.brief), limits.brief)
      if (action === 'read_source') {
        const id = field(args.channel) as Channel
        const grant = r.grants[id]
        check(this.sources && ['web', 'github', 'feishu'].includes(id) && grant, 'revoked')
        const result = await this.sources.read(id, grant, lead.route!.provider, args, signal, () =>
          check(current().r.grants[id] === grant, 'revoked')
        )
        check(current().r.grants[id] === grant, 'revoked')
        this.update((s) => {
          const active = get(s, room).active!
          active.sources = [...new Set([...(active.sources ?? []), id])]
        })
        return result
      }
      if (action === 'list') return jobs.map((j) => ({ ...entry(j), result: undefined }))
      if (action === 'form_team') {
        check(!r.crewId, 'revoked')
        const items = object(args.params).members
        check(Array.isArray(items) && items.length > 0 && items.length <= caps.members)
        const roster = items.map((item) => ({
          name: clean(field(object(item).name)),
          instruction: clean(field(object(item).instruction, 2000)),
        }))
        validateNames(this.state, roster)
        this.update((s) => {
          const x = get(s, room)
          x.proposal = { title: clean(field(args.title)), members: roster, actor: lead.id, route: lead.route! }
          x.revision++
        })
        return { needsApproval: true }
      }
      if (action === 'plan') {
        const plan = body()
        this.update((s) => {
          get(s, room).plan = plan
        })
        return { recorded: true }
      }
      if (action === 'consult') {
        const peer = members.find((b) => b.id === args.actor && b.id !== g.actor)
        check(peer, 'role')
        return { reply: await ask(peer, body()) }
      }
      if (action === 'recall') {
        const query = body().slice(0, 256).toLowerCase()
        const data = [
          ...r.messages
            .filter((m) => !m.withdrawn && (!m.personal || m.personal === preferences?.id))
            .map((m) => ({ id: m.id, text: m.body })),
          ...(r.memory
            ? [...(r.digests ?? []).map((d) => ({ id: d.id, text: d.summary })), ...r.notes.filter((n) => n.active)]
            : []),
        ]
        return data
          .filter((m) => m.text.toLowerCase().includes(query))
          .slice(-10)
          .map((m) => ({
            id: m.id,
            text: searchExcerpt(m.text, m.text.toLowerCase(), m.text.toLowerCase().indexOf(query), query.length),
          }))
      }
      if (action === 'read_skill') {
        const skill = skills().find((n) => n.id === args.id)
        check(skill, 'revoked')
        return { id: skill.id, body: skill.body }
      }
      if (action === 'remind') {
        const actor = field(args.actor, limits.title, true) || undefined
        check(!actor || r.members.includes(actor), 'role')
        const suggestion = {
          text: clean(body()),
          minutes: number(args.minutes, caps.maxMinutes, 1),
          every: number(args.every ?? 0, caps.maxMinutes),
          actor,
        }
        this.update((s) => {
          const x = get(s, room)
          x.suggestion = suggestion
          x.revision++
        })
        return { needsApproval: true }
      }
      if (action === 'remember') {
        check(this.engine.memoryInstalled, 'disabled')
        check(r.memory && r.notes.length < caps.recall)
        const text = clean(field(args.text, caps.snippet), caps.snippet)
        this.update((s) => {
          get(s, room).notes.unshift({ id: randomUUID(), text, source: id, active: false, updated: Date.now() })
        })
        return { needsApproval: true }
      }
      if (action === 'finish' || action === 'block') {
        if (action === 'finish')
          check(
            jobs.every((j) => ['done', 'cancelled', 'failed'].includes(j.status)),
            'busy'
          )
        decisionText = body()
        decision = action
        return { recorded: true }
      }
      const prior =
        jobs.find((j) => j.id === args.id) ??
        (g.previousTask && args.id === g.previousTask && action === 'continue'
          ? this.priorTask(r, g.previousTask)
          : undefined)
      if (action === 'delegate' || action === 'continue') {
        check(!g.readOnly, 'revoked')
        const key = field(args.key, 128)
        const prev = jobs.find((j) => j.key === key)
        if (prev) return entry(prev)
        check(jobs.length < r.assignments, 'budget')
        const text = body()
        const row = this.update((s) => {
          const x = get(s, room)
          const goal = x.active!
          let job: Job
          if (action === 'continue') {
            check(r.automatic && prior && prior.roleId && r.workers.includes(prior.roleId), 'revoked')
            const old = find(s, prior.id)
            job = continueJob(s, old, text)
            if (goal.previousTask === old.id) delete goal.previousTask
            if (old.status === 'review') {
              old.status = 'cancelled'
              old.report = taskKey(old)
              for (const pending of group(s, x, goal)) {
                if (
                  (pending.status === 'waiting' || pending.status === 'draft') &&
                  pending.depends.includes(old.id)
                ) {
                  pending.depends = pending.depends.map((d) => (d === old.id ? job.id : d))
                  pending.combine = pending.combine?.map((d) => (d === old.id ? job.id : d))
                  touch(pending)
                }
              }
            }
          } else {
            const target = r.targets.find((t) => t.id === args.workspace)
            const role = workers.find((w) => w.id === args.roleId)
            check(target && role, 'revoked')
            const deps = list(args.depends ?? [])
            check(
              deps.every((d) => jobs.some((j) => j.id === d)),
              'dependency'
            )
            check(args.isolated !== true || this.engine.host.tree, 'checkout')
            job = create(
              s,
              { ...target, title: '', sessions: [] },
              { title: args.title, brief: text, roleId: role.id, isolated: args.isolated === true, depends: deps }
            )
            if (args.combine === true) {
              check(
                job.isolated &&
                  !role.review &&
                  deps.length >= 2 &&
                  deps.every((d) =>
                    jobs.some(
                      (j) =>
                        j.id === d &&
                        j.status === 'done' &&
                        j.tree &&
                        j.acceptedHead &&
                        j.workspace === target.id &&
                        !j.merged
                    )
                  ),
                'dependency'
              )
              job.combine = deps
            }
            if (r.automatic) {
              job.status = 'waiting'
              job.policy = structuredClone(role)
              if (pool.length && (!role.route || role.allowPool))
                job.policy.route = { ...chooseRoute(pool, r.preference, args.complex === true, quote) }
              else job.policy.route ??= { ...lead.route! }
            }
          }
          job.key = key
          job.room = room
          job.goal = id
          goal.taskIds.push(job.id)
          x.revision++
          return job
        })
        this.engine.pump()
        return { ...entry(this.engine.row(row.id)), requiresConfirmation: !r.automatic }
      }
      check(prior, 'missing')
      if (action === 'status') {
        if (prior.status === 'review') requested.set(callId, taskKey(prior))
        return entry(prior)
      }
      if (action === 'inspect') {
        const preview = await inspect(prior)
        current()
        return preview
      }
      check(r.automatic && !g.readOnly, 'revoked')
      if (action === 'stop') {
        this.engine.stop(prior.id)
        return { stopped: true }
      }
      if (action === 'skill') {
        check(this.engine.memoryInstalled, 'disabled')
        check(prior.status === 'done' && this.state.notes.length < limits.notes, 'changed')
        const title = field(args.title),
          content = field(args.text, limits.result)
        this.update((s) =>
          s.notes.unshift({
            id: randomUUID(),
            job: prior.id,
            workspace: prior.workspace,
            root: prior.root,
            title: clean(title),
            body: clean(content),
            skill: true,
            active: false,
          })
        )
        return { needsApproval: true }
      }
      check(
        action === 'accept' && seenReceipts.has(taskKey(prior)) && prior.status === 'review' && prior.result,
        'changed'
      )
      const acceptedHead = prior.tree
        ? await inspect(prior)
            .then((v) => (v.canMerge ? v.head : undefined))
            .catch(() => undefined)
        : undefined
      current()
      this.update((s) => {
        const job = find(s, prior.id)
        check(job.revision === prior.revision && job.status === 'review', 'changed')
        job.acceptedHead = acceptedHead
        job.status = 'done'
        job.report = taskKey(job)
        touch(job)
        if (this.engine.memoryInstalled) learn(s, job)
      })
      this.engine.pump()
      return { accepted: true }
    }
    current()
    checkLimits()
    const catalog = await this.engine.host.capabilities?.(undefined, signal)
    current()
    const roles = workers.map((b) => ({
      id: b.id,
      name: b.name,
      readOnly: b.review,
      model: (!b.route || b.allowPool) && pool.length ? undefined : (b.route ?? lead.route!).model,
      usePool: (!b.route || b.allowPool) && !!pool.length,
      USDperThousand: (!b.route || b.allowPool) && pool.length ? undefined : quote(b.route ?? lead.route!),
      skills: b.skills.filter(id => catalog?.skills.includes(id)),
      tools: b.tools.filter(id => catalog?.tools.includes(id)),
      calls: catalog?.calls.filter(row => allowsCall(b, row.id)).map(row => row.id),
    }))
    const context = {
      goal: g.question,
      groupGoal: this.state.directory?.groups.find(group => group.id === r.crewId)?.goal,
      sessionExcerpt: g.context,
      attachedTask: g.previousTask ? entry(this.priorTask(r, g.previousTask)) : undefined,
      memberOpinions: Object.fromEntries([...peerReplies].map(([key, value]) => [key, excerpt(value, 800).text])),
      round: g.rounds + 1,
      roundLimit: r.rounds,
      assignmentLimit: r.assignments,
      preference: r.preference,
      authorizedAutomaticDispatch: r.automatic && !g.readOnly,
      briefingOnly: g.readOnly,
      lead: lead.id,
      members: members.map((b) => ({ id: b.id, name: b.name })),
      workers: roles,
      workspaces: r.targets.map((t) => ({
        id: t.id,
        name: this.engine.host.list().find((w) => w.id === t.id)?.title,
      })),
      authorizedSources: Object.keys(r.grants),
      sourceGuide: Object.keys(r.grants).length ? instructions : undefined,
      selectedSkills,
      availableSkills: skills()
        .slice(0, 40)
        .map((n) => ({ id: n.id, title: n.title, workspace: n.workspace })),
      requestedSkills: lead.skills.filter(id => catalog?.skills.includes(id)),
      priorDecisions: r.memory ? r.digests?.slice(0, 5) : undefined,
      modelPool: pool.map((route) => ({ model: route.model, USDperThousand: quote(route) })),
      approvedRoomMemory: memory(r),
      personalPreferences: preferences?.text,
      plan: r.plan,
      history: history(r, preferences?.id),
      tasks: projected,
      projectNotes: r.targets.flatMap((t) =>
        this.state.notes
          .filter((n) => n.active && !n.skill && n.root === t.root && n.workspace === t.id)
          .slice(0, 4)
          .map((n) => ({ workspace: t.id, title: n.title, excerpt: n.body.slice(0, 800) }))
      ),
    }
    const reply = await this.model({
      route: lead.route,
      system: leadPrompt(lead.instruction, !!g.readOnly, !!r.automatic),
      images: g.rounds === 0 ? g.images : undefined,
      input: JSON.stringify(context),
      signal,
      check: checkLimits,
      usage,
      tools: g.readOnly
        ? [
            {
              ...tool,
              description: 'Read only. ' + instructions,
              parameters: {
                ...tool.parameters,
                properties: {
                  ...tool.parameters.properties,
                  action: { type: 'string', enum: ['read_source', 'recall', 'read_skill'] },
                },
              },
            },
          ]
        : r.crewId ? [{
            ...tool,
            description: tool.description.replace(proposalHelp, ''),
            parameters: { ...tool.parameters, properties: { ...tool.parameters.properties,
              action: {type: 'string', enum: actions.filter(action => action !== 'form_team')} } },
          }] : [tool],
      invoke,
      needsDecision: () => !decision && missingDecision(current().jobs, r.automatic),
      replayed: (callId) => {
        const key = requested.get(callId)
        if (key) seenReceipts.add(key)
      },
      preview: (t) => {
        live.preview = clean(t, botLimits.output)
      },
    })
    current()
    this.update((s) => {
      const x = get(s, room),
        a = x.active!
      const tasks = group(s, x, a)
      line(x, 'assistant', decisionText || reply, {
        actor: lead.id,
        goal: id,
        route: lead.route,
        meter: { ...a.usage },
        sources: [
          ...new Set([
            ...(a.sources ?? []),
            ...r.messages.filter((m) => !m.withdrawn).flatMap((m) => m.sources ?? []),
          ]),
        ],
        personal: preferences?.id,
      })
      x.unread = true
      if (!decision && missingDecision(tasks, x.automatic)) {
        a.state = 'blocked'
        a.signal = 'noDecision'
      } else {
        a.state = decision === 'block' ? 'blocked' : tasks.some((j) => waitingFor(j) || changedReport(j)) ? 'waiting' : 'done'
      }
      if (a.state === 'done' && this.engine.memoryInstalled && x.memory && !a.readOnly) {
        const saved = tasks.filter((j) => j.status === 'done' && j.result)
        const evidence = saved
          .map((j) => ({ task: j.id, title: j.title, receipt: excerpt(j.result!, 180).text }))
          .slice(0, 4)
        if (evidence.length) {
          x.digests ??= []
          x.digests.unshift({
            id,
            summary: excerpt([a.question, ...evidence.map((e) => e.title + ' · ' + e.receipt)].join('\n'), 800).text,
          })
          x.digests.length = Math.min(x.digests.length, caps.recall)
        }
      }
    })
  }

  tick(now = Date.now()) {
    if (this.closed || this.checking) return
    this.checking = true
    try {
      const spaces = this.engine.host.list()
      for (const alarm of this.state.team?.alarms ?? []) {
        if (alarm.due > now || alarm.fail) continue
        const r = get(this.state, alarm.room)
        if (!permitted(r, spaces) || r.archived || !canRunRoom(this.state, r)) continue
        if (alarm.actor && ((r.active && !['done', 'cancelled'].includes(r.active.state)) || this.streams.has(r.id)))
          continue
        if (
          alarm.actor &&
          (!r.members.includes(alarm.actor) ||
            !isDeepStrictEqual(
              this.state.roles.find((b) => b.id === alarm.actor),
              alarm.profile
            ))
        ) {
          this.update((s) => {
            const t = team(s)
            t.alarms = t.alarms.filter((a) => a.id !== alarm.id)
            const x = get(s, r.id)
            line(x, 'notice', alarm.text)
            x.unread = true
          })
          continue
        }
        // Claim before execution. A missed interval is delivered once, never replayed in a burst.
        // 先认领再执行。错过的周期合并为一次，避免恢复时连续付费。
        this.update((s) => {
          const ts = team(s),
            x = get(s, r.id)
          const a = ts.alarms.find((v) => v.id === alarm.id)!
          if (a.every) a.due += a.every * (1 + Math.floor((now - a.due) / a.every))
          else ts.alarms = ts.alarms.filter((v) => v.id !== alarm.id)
          if (!a.actor) line(x, 'notice', a.text)
          x.unread = true
        })
        if (alarm.actor) {
          try {
            this.begin(r.id, alarm.actor, alarm.text, true)
          } catch {
            this.update((s) => line(get(s, r.id), 'notice', alarm.text))
          }
        }
      }
      for (const r of this.state.team?.rooms ?? []) {
        const g = r.active
        if (g?.state !== 'waiting' || this.streams.has(r.id)) continue
        try {
          scope(this.engine, r, g)
          const rows = group(this.state, r, g)
          if (!rows.some(changedReport)) {
            const overdue = rows.filter(
              (j) => working(j.status) && now - j.updated >= caps.lagMs && !g.stalled?.includes(j.id)
            )
            if (overdue.length)
              this.update((s) => {
                const x = get(s, r.id),
                  a = x.active!
                a.stalled = [...(a.stalled ?? []), ...overdue.map((j) => j.id)]
                x.unread = true
                x.revision++
              })
            continue
          }
          if (g.rounds >= r.rounds) {
            this.interrupt(r.id, g.id, 'budget')
            continue
          }
          this.update((s) => {
            get(s, r.id).active!.state = 'running'
          })
          this.engine.pump()
          this.launch(r.id, g.id)
        } catch {
          this.interrupt(r.id, g.id, 'revoked')
        }
      }
    } finally {
      this.checking = false
    }
  }
  async command(input: Input) {
    const op = field(input.op)
    if (['memo','forget','personal','forgetDigest'].includes(op)) check(this.engine.memoryInstalled, 'disabled')
    if (op === 'create') {
      const spec = roomSpec(input, this.engine)
      check(!this.state.directory || spec.crewId, 'revoked')
      const id = randomUUID()
      this.update((s) => {
        const ts = team(s)
        check(ts.rooms.length < caps.rooms, 'full')
        ts.rooms.unshift({ ...spec, grants: {}, id, messages: [], notes: [], revision: 1, created: Date.now() })
      })
      return
    }
    const r = get(this.state, input.room)
    check(permitted(r, this.engine.host.list()), 'revoked')
    if (!['read', 'remove', 'cancel', 'clear', 'stop', 'pauseReply', 'cancelAlarm'].includes(op))
      check(canRunRoom(this.state, r), 'revoked')
    if (op === 'source') {
      const channel = field(input.channel) as Channel
      check(['web', 'github', 'feishu'].includes(channel) && this.sources)
      const identity =
        input.enable === true
          ? await this.sources.identify(
              channel,
              AbortSignal.any([this.engine.lifetime.signal, AbortSignal.timeout(15000)])
            )
          : undefined
      if (input.enable === true) check(identity, 'unsupported')
      const abort = this.update((s) => {
        let interrupt = false
        const x = get(s, r.id)
        check(permitted(x, this.engine.host.list()) && input.revision === x.revision, 'changed')
        if (x.grants[channel] && x.grants[channel] !== identity) {
          for (const m of x.messages) if (m.sources?.includes(channel)) m.withdrawn = true
          if (
            x.active &&
            ongoing(x.active) &&
            (x.active.sources?.includes(channel) || x.active.state === 'running')
          ) {
            x.active!.state = 'interrupted'
            x.active!.signal = 'revoked'
            interrupt = true
          }
        }
        if (identity) x.grants[channel] = identity
        else delete x.grants[channel]
        x.revision++
        return interrupt
      })
      if (abort) this.streams.get(r.id)?.signal.abort()
      return
    }
    if (op === 'read') {
      if (r.unread)
        this.update((s) => {
          get(s, r.id).unread = false
        })
      return
    }
    if (op === 'pauseReply') {
      check(r.active?.state === 'running' && r.active.id === input.goal, 'changed')
      this.interrupt(r.id, r.active.id, 'paused')
      this.streams.get(r.id)?.signal.abort()
      return
    }
    if (op === 'adopt' || op === 'rejectTeam') {
      check(r.revision === input.revision && r.proposal, 'changed')
      const proposal = r.proposal
      this.update((s) => {
        const source = get(s, r.id)
        if (op === 'adopt') {
          check(!source.crewId, 'revoked')
          check(team(s).rooms.length < caps.rooms && s.roles.length + proposal.members.length <= limits.roles, 'full')
          const lead = s.roles.find((x) => x.id === proposal.actor)
          check(lead && source.members.includes(lead.id) && isDeepStrictEqual(lead.route, proposal.route), 'changed')
          validateNames(s, proposal.members)
          const bots = proposal.members.map((item) =>
            role({
              ...emptyRole,
              ...item,
              review: true,
              route: lead.route,
              steps: lead.steps,
              cost: lead.cost,
              tokens: lead.tokens,
            })
          )
          s.roles.push(...bots)
          team(s).rooms.unshift({
            id: randomUUID(),
            title: proposal.title,
            created: Date.now(),
            revision: 1,
            targets: structuredClone(source.targets),
            members: bots.map((b) => b.id),
            workers: [],
            pool: [],
            rounds: source.rounds,
            assignments: source.assignments,
            automatic: false,
            memory: false,
            preference: source.preference,
            messages: [],
            notes: [],
            grants: {},
          })
        }
        delete source.proposal
        source.revision++
      })
      return
    }
    if (op === 'stop') {
      check(r.active && input.goal === r.active.id && r.active.state !== 'done', 'changed')
      const tasks = group(this.state, r, r.active)
      this.update((s) => {
        const a = get(s, r.id)
        a.active!.state = 'cancelled'
        a.revision++
      })
      this.streams.get(r.id)?.signal.abort()
      for (const j of tasks) {
        const now = this.engine.row(j.id)
        if (!now.archived && (working(now.status) || now.status === 'waiting' || now.status === 'draft'))
          this.engine.stop(j.id)
      }
      return
    }
    if (op === 'steer') {
      const g = r.active
      check(
        g?.state === 'waiting' &&
          g.id === input.goal &&
          !this.streams.has(r.id) &&
          !g.readOnly &&
          input.revision === r.revision,
        'changed'
      )
      scope(this.engine, r, g)
      const text = clean(field(input.text, limits.brief), limits.brief)
      this.update((s) => {
        const x = get(s, r.id),
          a = x.active!
        line(x, 'user', text, { goal: g.id })
        a.question = excerpt(a.question, 1500).text + '\nOwner update: ' + text
        a.state = 'running'
      })
      this.engine.pump()
      this.launch(r.id, g.id)
      return
    }
    if (op === 'resume') {
      const g = r.active
      check(
        g &&
          g.id === input.goal &&
          !ongoing(g) &&
          !this.streams.has(r.id) &&
          ['blocked', 'interrupted'].includes(g.state),
        'changed'
      )
      scope(this.engine, r, g)
      const text = clean(field(input.text, limits.brief), limits.brief)
      this.update((s) => {
        const a = get(s, r.id)
        const old = a.active!
        line(a, 'user', text, { goal: old.id })
        old.question = clean(old.question.slice(0, limits.brief / 2) + '\nOwner update: ' + text, limits.brief * 2)
        old.rounds = 0
        old.discuss = []
        old.calls = 0
        old.usage = meter()
        old.state = 'running'
        delete old.signal
      })
      this.engine.pump()
      this.launch(r.id, g.id)
      return
    }
    if (op === 'dismiss') {
      check(r.revision === input.revision, 'changed')
      this.update((s) => {
        const x = get(s, r.id)
        delete x.suggestion
        x.revision++
      })
      return
    }
    if (op === 'alarm') {
      const minutes = number(input.minutes, caps.maxMinutes, 1)
      const every = number(input.every, caps.maxMinutes)
      const actor = field(input.actor, limits.title, true) || undefined
      check(!actor || r.members.includes(actor), 'role')
      this.update((s) => {
        const ts = team(s)
        check(ts.alarms.length < caps.alarms, 'full')
        if (input.suggestion === true) {
          const x = get(s, r.id)
          check(input.revision === x.revision && x.suggestion, 'changed')
          delete x.suggestion
          x.revision++
        }
        ts.alarms.push({
          room: r.id,
          id: randomUUID(),
          text: clean(field(input.text, limits.result)),
          due: Date.now() + minutes * caps.interval,
          every: every * caps.interval,
          actor,
          profile: actor ? structuredClone(s.roles.find((x) => x.id === actor)) : undefined,
        })
      })
      return
    }
    if (op === 'cancelAlarm') {
      this.update((s) => {
        const ts = team(s)
        ts.alarms = ts.alarms.filter((a) => a.id !== input.id || a.room !== r.id)
      })
      return
    }
    if (op === 'forgetDigest') {
      this.update((s) => {
        const a = get(s, r.id)
        a.digests = a.digests?.filter((d) => d.id !== input.id)
        a.revision++
      })
      return
    }
    if (op === 'personal') {
      check(r.members.length === 1 && input.actor === r.members[0] && r.revision === input.revision, 'changed')
      const actor = r.members[0]!
      const member = this.state.roles.find((x) => x.id === actor)
      check(
        member?.route &&
          isDeepStrictEqual(input.route, member.route) &&
          input.previous === personal(this.state, r)?.id,
        'changed'
      )
      const text = clean(field(input.text, caps.snippet, true), caps.snippet)
      const route = member.route
      this.update((s) => {
        const ts = team(s)
        ts.personal = (ts.personal ?? []).filter((p) => p.actor !== actor)
        if (text) ts.personal.push({ actor, route, text, id: randomUUID() })
        for (const x of ts.rooms) if (x.members.length === 1 && x.members[0] === actor) x.revision++
      })
      return
    }
    if (op === 'memo' || op === 'forget') {
      this.update((s) => {
        const a = get(s, r.id)
        const old = a.notes.find((n) => n.id === input.id)
        if (input.id) check(old && old.updated === input.updated, 'changed')
        if (old) a.notes = a.notes.filter((n) => n.id !== old.id)
        if (op === 'memo') {
          check(a.notes.length < caps.recall, 'full')
          a.notes.unshift({
            id: old?.id ?? randomUUID(),
            updated: Date.now(),
            source: old?.source ?? 'owner',
            active: input.active === true,
            text: clean(field(input.text, caps.snippet), caps.snippet),
          })
        }
        a.revision++
      })
      return
    }
    check(!ongoing(r.active) && !this.streams.has(r.id), 'busy')
    if (op === 'clear') {
      check(input.revision === r.revision && (!r.active || ['done', 'cancelled'].includes(r.active.state)), 'busy')
      this.update((s) => {
        const x = get(s, r.id)
        x.messages = []
        delete x.active
        delete x.plan
        delete x.proposal
        delete x.suggestion
        x.unread = false
        x.revision++
      })
      return
    }
    if (op === 'update') {
      const spec = roomSpec(input, this.engine)
      check(r.crewId === spec.crewId, 'revoked')
      check(r.revision === input.revision && isDeepStrictEqual(spec.targets, r.targets), 'changed')
      check(!r.active || ['cancelled', 'done'].includes(r.active.state), 'busy')
      this.update((s) => {
        const x = get(s, r.id)
        Object.assign(x, spec)
        x.revision++
      })
      return
    }
    if (op === 'remove') {
      check(
        r.revision === input.revision &&
          !this.state.jobs.some(
            (j) => j.room === r.id && (working(j.status) || j.status === 'waiting' || j.status === 'draft')
          ),
        'busy'
      )
      this.update((s) => {
        const ts = team(s)
        ts.rooms = ts.rooms.filter((x) => x.id !== r.id)
        ts.alarms = ts.alarms.filter((x) => x.room !== r.id)
      })
      return
    }
    if (op === 'announce') {
      this.update((s) => line(get(s, r.id), 'announcement', field(input.text, limits.brief)))
      return
    }
    check(op === 'send' && input.revision === r.revision, 'changed')
    check(!r.active || ['cancelled', 'done'].includes(r.active.state), 'busy')
    const message = clean(field(input.text, limits.brief), limits.brief)
    const mentions = crewTargets(message, r, this.state.roles)
    const actor = mentions.length && !mentions.includes(field(input.actor)) ? mentions[0]! : field(input.actor)
    const discuss = mentions.length ? mentions : input.discuss === true ? r.members : []
    let images: Goal['images']
    if (input.images !== undefined) {
      check(this.sources?.images && r.members.includes(actor), 'revoked')
      const roles = snapshot(this.state, r)
      const routes = roles.filter((b) => b.id === actor || discuss.includes(b.id)).map((b) => b.route!)
      images = await this.sources.images(input.images, routes, this.engine.lifetime.signal)
      const now = get(this.state, r.id)
      check(now.revision === input.revision && isDeepStrictEqual(snapshot(this.state, now), roles), 'changed')
    }
    this.begin(r.id, actor, message, false, {
      images,
      previousTask: field(input.previousTask, limits.title, true) || undefined,
      discuss,
      context: clean(field(input.context, limits.brief, true), limits.brief),
    })
  }
  dispose() {
    this.closed = true
    for (const live of this.streams.values()) live.signal.abort()
    this.streams.clear()
  }
}
