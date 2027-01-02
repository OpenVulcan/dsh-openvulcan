import { botRole } from './contracts.ts'
import { isDeepStrictEqual } from 'node:util'
import { randomUUID } from 'node:crypto'
import {
  check,
  checkAssignment,
  clean,
  create,
  continueJob,
  dependencies,
  field,
  find,
  learn,
  list,
  number,
  object,
  queue,
  role,
  touch,
  type Input,
} from './board.ts'
import { isBotRole, limits, working, type Workspace } from './contracts.ts'
import { inspect, repository } from './integration.ts'
import { available, prompt, summarize, transcript } from './execution.ts'
import type { Engine } from './engine.ts'

function workspace(engine: Engine, input: Input) {
  const space = engine.host.list().find((s) => s.id === input.workspace)
  check(space && space.root === input.root, 'revoked')
  return space
}
function session(space: Workspace, value: unknown) {
  const id = field(value)
  check(space.sessions.includes(id), 'revoked')
  return id
}
function current(engine: Engine, input: Input) {
  const row = engine.row(field(input.id))
  check(row.revision === input.revision, 'changed')
  if (input.action === 'stop') available(engine.host, row)
  else engine.verify(row)
  return row
}
export function visible(spaces: Workspace[], target: { workspace: string; root: string }) {
  return spaces.some((w) => w.id === target.workspace && target.root === w.root)
}
export function view(engine: Engine) {
  const spaces = engine.host.list(),
    state = engine.state
  const { profiles: _profiles, team: _private, ...data } = state
  return {
    ...data,
    roles: data.directory ? data.roles.filter(r => isBotRole(r.id)) : data.roles,
    spaces,
    jobs: state.jobs.filter(
      (j) =>
        visible(spaces, j) &&
        (!j.session || spaces.some((s) => s.id === j.workspace && s.sessions.includes(j.session!)))
    ),
    notes: state.notes.filter((n) => visible(spaces, n)),
    repos: state.repos.filter((s) => visible(spaces, s)),
    coordinators: state.coordinators.filter((c) =>
      spaces.some((s) => s.id === c.workspace && s.root === c.root && s.sessions.includes(c.id))
    ),
    memoryInstalled: engine.memoryInstalled,
    worktrees: !!engine.host.tree,
    pricing: !!engine.host.pricing,
  }
}
function sActive(engine: Engine, id: string) {
  return engine.state.team?.rooms.some(
    (r) => r.active?.taskIds.includes(id) && r.active.state !== 'done' && r.active.state !== 'cancelled'
  )
}
export async function action(engine: Engine, input: Input) {
  const op = input.action,
    db = engine.db
  if (op === 'list') return
  if (op === 'profile') {
    const value = object(input.value)
    const id = field(value.id)
    check(isBotRole(id), 'role')
    db.update(s => {
      const current = s.roles.find(r => r.id === id)
      check(current && isDeepStrictEqual(JSON.parse(JSON.stringify(current)), input.previous), 'changed')
      check(!s.team?.rooms.some(r => r.active && !['done','cancelled'].includes(r.active.state)
        && r.active.roleSnapshots.some(b => b.id === id)), 'busy')
      // Accept execution constraints only, even if a client submits identity or permissions.
      // 只接受执行限制，不接受客户端提交的身份、授权和模型。
      const { review, tools, blocked, calls, skills, parallel, steps, tokens, cost } =
        role({ ...value, name: current.name, instruction: '', route: undefined })
      const profiles = s.profiles ??= {}
      profiles[id] = { review, tools, ...(blocked && {blocked}), ...(calls && {calls}), skills, parallel, steps, tokens, cost, ...(value.allowPool === true && {allowPool: true}) }
      for (const j of s.jobs) if (j.roleId === id && j.status === 'draft') touch(j)
    })
    return
  }
  if (op === 'role') {
    const item = role(input.value)
    check(!isBotRole(item.id), 'role')
    check(!item.id || !input.previous || object(input.previous).id === item.id, 'changed')
    db.update((s) => {
      const i = s.roles.findIndex((r) => r.id === item.id)
      check(!s.directory || i >= 0, 'role')
      check(
        !s.roles.some(
          (r) =>
            !isBotRole(r.id) && r.id !== item.id && r.name.normalize('NFKC').toLowerCase() === item.name.normalize('NFKC').toLowerCase()
        ),
        'duplicate'
      )
      if (i >= 0) {
        check(
          !s.team?.rooms.some(
            (r) =>
              r.active &&
              !['done', 'cancelled'].includes(r.active.state) &&
              r.active.roleSnapshots.some((b) => b.id === item.id)
          ),
          'busy'
        )
        check(
          item.route || !s.team?.rooms.some((r) => r.members.includes(item.id) || r.pool.includes(item.id)),
          'role'
        )
        check(JSON.stringify(s.roles[i]) === JSON.stringify(input.previous), 'changed')
        s.roles[i] = item
        for (const j of s.jobs) if (j.roleId === item.id && j.status === 'draft') touch(j)
      } else {
        check(!input.previous && !object(input.value).id, 'changed')
        check(s.roles.length < limits.roles, 'full')
        s.roles.push(item)
      }
    })
    return
  }
  if (op === 'removeRole') {
    check(!isBotRole(field(input.id)), 'role')
    db.update((s) => {
      check(
        !s.jobs.some((j) => j.roleId === input.id && (working(j.status) || ['waiting', 'draft'].includes(j.status))),
        'busy'
      )
      check(
        !s.team?.rooms.some(
          (r) =>
            r.members.includes(String(input.id)) ||
            r.workers.includes(String(input.id)) ||
            r.pool.includes(String(input.id))
        ),
        'busy'
      )
      check(s.roles.length > 1, 'role')
      s.roles = s.roles.filter((r) => r.id !== input.id)
      if (s.team?.personal) s.team.personal = s.team.personal.filter((p) => p.actor !== input.id)
    })
    return
  }
  if (op === 'learning' || op === 'note' || op === 'forget') check(engine.memoryInstalled, 'disabled')
  if (op === 'learning') {
    db.update((s) => {
      s.learning = input.enabled === true
    })
    return
  }
  if (op === 'sync') {
    await engine.refresh()
    return
  }
  if (op === 'repo') {
    const space = workspace(engine, input),
      repo = repository(input.repo)
    db.update((s) => {
      s.repos = s.repos.filter((v) => v.repo !== repo || v.workspace !== space.id)
      if (input.enabled === true) {
        check(s.repos.length < limits.repos, 'full')
        s.repos.push({ workspace: space.id, root: space.root, repo })
        s.checked = undefined
      }
    })
    return
  }
  if (op === 'coordinate') {
    const space = workspace(engine, input),
      id = session(space, input.session)
    check(!engine.assigned(id), 'busy')
    db.update((s) => {
      if (
        input.enabled === true &&
        s.coordinators.some((c) => c.id === id && c.workspace === space.id && c.root === space.root)
      )
        return
      s.coordinators = s.coordinators.filter((c) => c.id !== id)
      if (input.enabled === true) s.coordinators.push({ id, workspace: space.id, root: space.root })
      for (const j of s.jobs)
        if (j.owner === id && j.acknowledged) {
          delete j.acknowledged
          touch(j)
        }
    })
    engine.host.invalidate?.()
    return
  }
  if (op === 'note' || op === 'forget') {
    db.update((s) => {
      const prior = s.notes.find((n) => n.id === input.id)
      if (input.id) check(prior && JSON.stringify(prior) === JSON.stringify(input.previous), 'changed')
      if (prior) check(visible(engine.host.list(), prior), 'revoked')
      if (prior) s.notes = s.notes.filter((n) => n.id !== input.id)
      if (op === 'forget') return
      const jobId = prior ? prior.job : input.job
      const job = jobId ? find(s, jobId) : undefined
      const target = job ?? prior
      const project = target ? { id: target.workspace, root: target.root } : workspace(engine, input)
      if (!prior && job) engine.verify(job)
      check(s.notes.length < limits.notes, 'full')
      s.notes.unshift({
        id: prior?.id ?? randomUUID(),
        title: clean(field(input.title)),
        body: clean(field(input.body, limits.result)),
        job: job?.id,
        workspace: project.id,
        root: project.root,
        skill: prior?.skill ?? input.skill === true,
        active: input.active === true,
      })
    })
    engine.host.invalidate?.()
    return
  }
  if (op === 'summary' || op === 'link') {
    const space = workspace(engine, input),
      id = session(space, input.session)
    const events = await engine.host.events(id)
    session(workspace(engine, input), id)
    if (op === 'summary') return { summary: input.thread === true ? transcript(events) : summarize(events) }
    const message = events.findLast(prompt)
    check(message?.type === 'user/message', 'empty')
    const key = message.data.id
    const job = db.update((s) => {
      check(!s.jobs.some((j) => j.session === id && j.message === key), 'duplicate')
      // The host routes turn events by session. A new link must not take over an active turn.
      // 宿主按会话转发回合事件，避免新关联抢占执行中的任务。
      check(!s.jobs.some((j) => j.session === id && working(j.status)), 'busy')
      const j = create(s, space, input)
      j.session = id
      j.message = key
      j.link = true
      j.status = 'running'
      return j
    })
    await engine.price(job.id)
    engine.observe(job.id, events)
    const live = engine.host.agent(id)
    if (live) engine.observe(job.id, live.session.snapshotEvents())
    return
  }
  if (op === 'create') {
    const space = workspace(engine, input)
    db.update((s) => {
      const job = create(s, space, input)
      if (input.owner) {
        check(
          view(engine).coordinators.some((c) => c.id === input.owner),
          'revoked'
        )
        job.owner = field(input.owner)
      }
      if (job.parent) engine.verify(find(s, job.parent))
      for (const id of job.depends) engine.verify(find(s, id))
    })
    return
  }
  const job = current(engine, input)
  if (op === 'stop') {
    engine.stop(job.id)
    return
  }
  if (op === 'archive') {
    check(!sActive(engine, job.id), 'busy')
    check(!working(job.status) && job.status !== 'waiting', 'busy')
    engine.change(job.id, (j) => {
      j.archived = !j.archived
    })
    return
  }
  if (op === 'remove') {
    check(
      !sActive(engine, job.id) &&
        job.archived &&
        !working(job.status) &&
        !engine.state.jobs.some((j) => j.depends.includes(job.id) || j.parent === job.id),
      'busy'
    )
    db.update((s) => {
      s.jobs = s.jobs.filter((r) => r.id !== job.id)
      s.notes = s.notes.filter((n) => n.job !== job.id)
    })
    engine.host.invalidate?.()
    return
  }
  check(!job.archived, 'changed')
  if (op === 'inspect') {
    const preview = await inspect(job)
    current(engine, input)
    return preview
  }
  if (op === 'merge') {
    await engine.merge(job, field(input.head))
    return
  }
  if (op === 'remind') {
    engine.change(job.id, (j) => {
      j.due = input.minutes ? Date.now() + number(input.minutes, 525600, 1) * 60_000 : undefined
    })
    return
  }
  if (op === 'revise') {
    check(job.status === 'draft' && !job.combine, 'changed')
    engine.change(job.id, (j) => {
      j.title = clean(field(input.title))
      j.brief = clean(field(input.brief, limits.brief), limits.brief)
      j.roleId = field(input.roleId)
      checkAssignment(engine.state, j.roleId, j)
      if (j.room) {
        const room = engine.state.team?.rooms.find((r) => r.id === j.room)
        check(room && room.active && room.active.id === j.goal, 'changed')
        check(
          room?.workers.includes(j.roleId) &&
            list(input.depends ?? j.depends).every((id) => room?.active?.taskIds.includes(id)),
          'revoked'
        )
      }
      check(
        engine.state.roles.some((r) => r.id === j.roleId),
        'role'
      )
      j.depends = dependencies(engine.state, input.depends ?? j.depends, j.id)
      for (const id of j.depends) engine.verify(engine.row(id))
      j.isolated = input.isolated === true
    })
    return
  }
  if (op === 'continue') {
    check(!sActive(engine, job.id), 'busy')
    db.update((s) => continueJob(s, find(s, job.id), input.brief))
    engine.pump()
    return
  }
  if (op === 'queue') {
    if (job.room) {
      const goal = engine.state.team?.rooms.find((r) => r.id === job.room)?.active
      check(goal && goal.id === job.goal && ['running', 'waiting'].includes(goal.state), 'busy')
    }
    for (const id of dependencies(engine.state, job.depends, job.id)) engine.verify(engine.row(id))
    check(!job.isolated || engine.host.tree, 'checkout')
    db.update((s) => {
      const j = find(s, job.id)
      if (isBotRole(j.roleId)) {
        const bot = s.roles.find(r => r.id === j.roleId)
        check(bot && isDeepStrictEqual(JSON.parse(JSON.stringify(bot)), input.previous), 'changed')
      }
      queue(s, j)
    })
    engine.pump()
    return
  }
  if (op === 'pause') {
    check(job.status === 'waiting' && job.resumeAfter === undefined, 'busy')
    engine.change(job.id, (j) => {
      j.status = 'draft'
      delete j.policy
    })
    return
  }
  if (op === 'accept') {
    check(job.status === 'review' || (job.status === 'draft' && input.manual === true), 'changed')
    const acceptedHead = job.tree
      ? await inspect(job)
          .then((v) => (v.canMerge ? v.head : undefined))
          .catch(() => undefined)
      : undefined
    current(engine, input)
    db.update((s) => {
      const j = find(s, job.id)
      j.acceptedHead = acceptedHead
      j.status = 'done'
      delete j.due
      touch(j)
      if (engine.memoryInstalled) learn(s, j)
    })
    engine.pump()
    return
  }
  if (op === 'return') {
    check(job.owner && ['done', 'review', 'failed'].includes(job.status) && job.result, 'changed')
    check(
      view(engine).coordinators.some((c) => c.id === job.owner),
      'revoked'
    )
    engine.change(job.id, (j) => {
      j.acknowledged = true
    })
    return
  }
  check(false)
}

export function planner(engine: Engine, id: string, input: Input, requestId: string) {
  const board = view(engine)
  const owner = board.coordinators.find((c) => c.id === id)
  check(owner && !engine.assigned(id), 'revoked')
  const tasks = board.jobs.filter((j) => j.owner === id && !j.archived)
  if (input.action === 'list')
    return {
      tasks: tasks.slice(0, 50).map((j) => ({ id: j.id, status: j.status, title: j.title, receipt: j.acknowledged })),
      roles: board.roles.filter(r => !board.directory?.bots.some(b => b.privateBot && r.id === botRole(b.id)))
        .map((r) => ({ id: r.id, name: r.name, review: r.review })),
      workspaces: board.spaces.map((w) => ({ id: w.id, title: w.title })),
    }
  if (input.action === 'result') {
    const j = tasks.find((t) => t.id === input.id)
    check(j?.acknowledged, 'revoked')
    return { status: j.status, result: j.result, session: j.session }
  }
  check(input.action === 'propose' && requestId)
  const prev = board.jobs.find((j) => j.owner === id && j.key === requestId)
  if (prev) return { id: prev.id, status: prev.status }
  const space = board.spaces.find((w) => w.id === (input.workspace ?? owner.workspace))
  check(space, 'revoked')
  return engine.db.update((s) => {
    const j = create(s, space, input)
    check(!j.parent && j.depends.every((d) => tasks.some((t) => t.id === d)))
    j.owner = id
    j.key = field(requestId, 256)
    return { id: j.id, status: 'draft', requiresConfirmation: true }
  })
}
