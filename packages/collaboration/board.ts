import { compact } from './cobot/cobot-compact.ts'
import { randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import {
  surfaces, botRole, canAssign, canRunRoom, isBotRole, type BotDirectory,
  emptyRole,
  limits,
  reviewTools,
  working,
  type Board,
  type Job,
  type Role,
  type Workspace,
} from './contracts.ts'

export class Rejected extends Error {}
export function check(ok: unknown, issue = 'invalid'): asserts ok {
  if (!ok) throw new Rejected(issue)
}
export function field(input: unknown, max: number = limits.title, optional = false) {
  if (optional && input == null) return ''
  check(typeof input === 'string' && input.length <= max && !input.includes('\0'))
  check(optional || input.trim())
  return input.trim()
}
export function number(input: unknown, max: number, min = 0, decimal = false) {
  check(typeof input === 'number' && input >= min && input <= max && (decimal || Number.isInteger(input)))
  return input
}
export function list(values: unknown, max: number = limits.references) {
  check(Array.isArray(values) && values.length <= max)
  return [...new Set(values.map((v) => field(v, 256)))]
}
export function clean(text: string, max: number = limits.result) {
  return compact(
    text
      .replace(/-----BEGIN [^-]*PRIVATE KEY-----[\s\S]*?(?:-----END [^-]*PRIVATE KEY-----|$)/gi, '[hidden]')
      .replace(/\b(?:sk-|gh[pousr]_|github_pat_|tvly-|xox[bpa]-)[\w-]{8,}/gi, '[hidden]')
      .replace(/((?:bearer\s+|(?:api[_-]?key|password|secret|token)["']?\s*[:=]\s*["']?))[\w./+=-]+/gi, '$1[hidden]'),
    max
  )
}
export type Input = Record<string, unknown>
export function object(value: unknown): Input {
  check(value && typeof value === 'object' && !Array.isArray(value))
  return value as Input
}
export function role(input: unknown): Role {
  const r = object(input)
  const route = r.route ? object(r.route) : undefined
  const effort = route && field(route.reasoningEffort, 80, true)
  const blocked = list(r.blocked ?? [], surfaces.length)
  check(blocked.every(id => surfaces.some(s => id === s)))
  const tools = list(r.tools, limits.tools)
  check(typeof r.review === 'boolean')
  if (r.review) check(tools.every((t) => reviewTools.includes(t)))
  return {
    id: field(r.id, 128, true) || randomUUID(),
    name: field(r.name),
    instruction: field(r.instruction, 2000, true),
    route: route && {
      provider: field(route.provider, 512),
      model: field(route.model, 512),
      ...(effort && { reasoningEffort: effort }),
    },
    review: r.review,
    ...(blocked.length && { blocked: surfaces.filter(id => blocked.includes(id)) }),
    tools,
    ...(r.calls !== undefined && { calls: list(r.calls, limits.calls) }),
    skills: list(r.skills),
    parallel: number(r.parallel, limits.parallel, 1),
    steps: number(r.steps, limits.steps, 1),
    tokens: number(r.tokens, limits.tokens),
    cost: number(r.cost, limits.cost, 0, true),
  }
}
export function fresh(): Board {
  return {
    jobs: [],
    notes: [],
    repos: [],
    learning: false,
    coordinators: [],
    roles: [
      {
        ...emptyRole,
        id: 'develop',
        name: 'Development',
        instruction: 'Implement the requested change. Preserve unrelated edits and verify the result.',
      },
      {
        ...emptyRole,
        id: 'review',
        name: 'Review',
        review: true,
        instruction: 'Inspect only. Report concrete findings, severity, evidence and remaining uncertainty.',
      },
      {
        ...emptyRole,
        id: 'test',
        name: 'Verification',
        instruction: 'Run targeted checks and report what passed, failed or was not verified.',
      },
      {
        ...emptyRole,
        id: 'research',
        name: 'Research',
        review: true,
        instruction: 'Gather evidence, cite sources and flag uncertainty.',
      },
      {
        ...emptyRole,
        id: 'office',
        name: 'Documents',
        instruction: 'Use the available document skills. Check the generated files before handing off.',
      },
    ],
  }
}

function project(state: Board, directory?: BotDirectory): Board {
  if (!directory) return state
  const bots = directory.bots.map(({id, name, instruction, route}) => ({
    ...emptyRole, ...state.profiles?.[botRole(id)], id: botRole(id), name, instruction, ...(route && {route}),
  }))
  return { ...state, directory, roles: [...bots, ...state.roles] }
}

export function checkAssignment(state: Board, id: string | undefined, target: { workspace: string; root: string }) {
  check(canAssign(state, id, target.workspace, target.root), 'revoked')
}

// DSH can briefly overlap two plugin instances. A stale instance cannot issue a second delivery.
// 热重载可能短时存在两个实例，旧实例不能用过期状态再次派发。
export class Ledger {
  private db: DatabaseSync
  private version = 0
  private data: Board
  constructor(file = ':memory:', private readonly directory?: () => BotDirectory) {
    const db = (this.db = new DatabaseSync(file))
    db.exec(
      'PRAGMA busy_timeout=3000; PRAGMA secure_delete=ON; CREATE TABLE IF NOT EXISTS board (id INTEGER PRIMARY KEY CHECK(id=1), revision INTEGER NOT NULL, data TEXT NOT NULL)'
    )
    const initial = fresh()
    if (directory) initial.roles = []
    db.prepare('INSERT OR IGNORE INTO board VALUES (1,0,?)').run(JSON.stringify(initial))
    const row = db.prepare('SELECT * FROM board WHERE id=1').get()!
    this.version = Number(row.revision)
    this.data = JSON.parse(String(row.data))
  }
  get state() {
    const state = this.data
    const load = this.directory
    if (!load) return state
    // Ordinary DSH session events only need jobs. Resolve grants once per workflow read.
    // 普通会话事件只读取任务，编排读取时再按次解析实时授权。
    let live: Board | undefined
    const read = () => live ??= project(state, load())
    return { ...state, get roles() { return read().roles }, get directory() { return read().directory } }
  }
  get revision() {
    return this.version
  }
  update<T>(commit: (next: Board) => T) {
    const next = project(structuredClone(this.data), this.directory?.())
    const result = commit(next)
    if (this.directory) {
      delete next.directory
      next.roles = next.roles.filter(r => !isBotRole(r.id))
    }
    const stored = this.db
      .prepare('UPDATE board SET data=?, revision=revision+1 WHERE id=1 AND revision=?')
      .run(JSON.stringify(next), this.version)
    if (stored.changes !== 1) {
      const row = this.db.prepare('SELECT revision,data FROM board WHERE id=1').get()!
      this.version = Number(row.revision)
      this.data = JSON.parse(String(row.data))
      throw new Rejected('changed')
    }
    this.version++
    this.data = next
    return result
  }
  close() {
    this.db.close()
  }
}
export function find(state: Board, id: unknown) {
  const job = state.jobs.find((j) => j.id === id)
  check(job, 'missing')
  return job
}
export function touch(job: Job) {
  job.revision++
  job.updated = Date.now()
}
export function create(state: Board, space: Workspace, input: Input) {
  check(state.jobs.length < limits.jobs, 'full')
  const parent = input.parent ? find(state, input.parent) : undefined
  check(!parent?.archived)
  const deps = dependencies(state, input.depends ?? [])
  const roleId = field(input.roleId, 128, true) || undefined
  checkAssignment(state, roleId, {workspace: space.id, root: space.root})
  if (roleId) check(state.roles.some((r) => r.id === roleId))
  const job: Job = {
    id: randomUUID(),
    workspace: space.id,
    root: space.root,
    created: Date.now(),
    updated: Date.now(),
    revision: 1,
    title: clean(field(input.title)),
    brief: clean(field(input.brief, limits.brief), limits.brief),
    parent: parent?.id,
    depends: deps,
    roleId,
    status: 'draft',
    isolated: input.isolated === true,
  }
  state.jobs.unshift(job)
  return job
}
export function dependencies(state: Board, input: unknown, target?: string) {
  const ids = list(input),
    seen = new Set<string>()
  const visit = (id: string) => {
    check(id !== target, 'dependency')
    if (seen.has(id)) return
    seen.add(id)
    const job = find(state, id)
    check(
      !['failed', 'cancelled', 'uncertain'].includes(job.status) && (!job.archived || job.status === 'done'),
      'dependency'
    )
    for (const dep of job.depends) visit(dep)
  }
  for (const id of ids) visit(id)
  return ids
}
export function ready(state: Board, job: Job) {
  if (job.status !== 'waiting' || job.archived || !job.policy) return false
  if (job.room) {
    const current = state.team?.rooms.find((r) => r.id === job.room)?.active
    if (!current || current.id !== job.goal || !['running', 'waiting'].includes(current.state)) return false
  }
  if (!job.depends.every((id) => state.jobs.some((d) => d.id === id && d.status === 'done'))) return false
  const live = state.jobs.filter((j) => !j.link && working(j.status))
  if (live.length >= limits.parallel || live.filter((j) => j.roleId === job.roleId).length >= job.policy.parallel)
    return false
  // Serialize writers sharing the same checkout. Reviews can run concurrently.
  // 同目录写任务串行，隔离工作树和只读审核可以并行。
  return (
    job.isolated || job.policy.review || !live.some((j) => j.root === job.root && !j.policy?.review && !j.isolated)
  )
}
export function queue(state: Board, job: Job) {
  check(job.status === 'draft' && !job.archived)
  const selected = state.roles.find((r) => r.id === job.roleId)
  check(selected, 'role')
  checkAssignment(state, selected.id, job)
  job.policy = structuredClone(selected)
  delete job.issue
  job.status = 'waiting'
  touch(job)
}
// A continuation is a separate receipt, pinned to the last acknowledged turn and its original authorization.
// 续接沿用原会话和授权快照，但每轮回执独立。用户接管后的新消息不能作为委派上下文。
export function continueJob(state: Board, prior: Job, instruction: unknown) {
  check(
    prior.session &&
      prior.policy &&
      prior.end !== undefined &&
      !prior.archived &&
      !prior.merged &&
      !prior.link &&
      ['review', 'done', 'failed'].includes(prior.status) &&
      prior.result &&
      prior.route,
    'changed'
  )
  check(
    !state.jobs.some(
      (j) =>
        j.session === prior.session &&
        (working(j.status) || j.status === 'waiting' || (j.resumeAfter === prior.end && j.message))
    ),
    'busy'
  )
  if (prior.room && isBotRole(prior.roleId)) {
    const room = state.team?.rooms.find(r => r.id === prior.room)
    check(room && canRunRoom(state, room) && room.workers.includes(prior.roleId!), 'revoked')
  }
  checkAssignment(state, prior.roleId, prior)
  const job = create(
    state,
    { id: prior.workspace, root: prior.root, title: prior.title, sessions: [] },
    { title: prior.title, brief: instruction, parent: prior.id, isolated: prior.isolated }
  )
  job.policy = structuredClone(prior.policy)
  job.policy.route = { ...prior.route }
  job.roleId = prior.roleId
  job.session = prior.session
  job.tree = prior.tree
  job.combine = prior.combine
  job.heads = prior.heads
  job.resumeAfter = prior.end
  job.status = 'waiting'
  touch(prior)
  return job
}
export function learn(state: Board, job: Job) {
  if (!state.learning || !job.actions?.length || !job.policy || state.notes.length >= limits.notes) return
  const actions = job.actions.join(' → ')
  if (
    state.notes.some(
      (n) => n.skill && n.workspace === job.workspace && n.root === job.root && n.body.includes(actions)
    )
  )
    return
  const prior = state.jobs.find(
    (j) =>
      j.id !== job.id &&
      !j.archived &&
      j.status === 'done' &&
      j.workspace === job.workspace &&
      j.root === job.root &&
      j.actions?.join(' → ') === actions &&
      j.roleId === job.roleId &&
      j.session !== job.session &&
      !j.parent &&
      !job.parent
  )
  if (!prior) return
  state.notes.unshift({
    id: randomUUID(),
    job: job.id,
    workspace: job.workspace,
    root: job.root,
    skill: true,
    active: false,
    title: job.title,
    body: clean([job.policy.instruction, actions, 'Verify the result and record any outstanding issues.'].join('\n')),
  })
}
