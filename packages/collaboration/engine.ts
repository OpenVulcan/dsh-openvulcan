import { allowsCall, restricted } from './tool-access.ts'
import { randomUUID } from 'node:crypto'
import type { Pricing } from '../usage/prices.ts'
import {
  available,
  brief,
  allowsStep,
  meter,
  permitted,
  receipt,
  sameRoute,
  type Services,
  type Agent,
} from './execution.ts'
import { checkAssignment, check, clean, find, Ledger, ready, Rejected, touch } from './board.ts'
import { canRunRoom, isBotRole, withinCeiling, limits, working, type Job, type Route } from './contracts.ts'
import { checkout, combine, integrate, issues } from './integration.ts'

export class Engine {
  readonly lifetime = new AbortController()
  private launching = new Set<string>()
  private merging = new Set<string>()
  private masks = new Map<string, () => void>()
  private pricing = new Map<string, Pricing>()
  private refreshing?: Promise<void>
  private closed = false
  private recovering = false
  constructor(
    readonly db: Ledger,
    readonly host: Services,
    private readonly readIssues = issues
  ) {}
  change(id: string, fn: (j: Job) => void) {
    check(!this.closed, 'disabled')
    this.db.update((s) => {
      const row = find(s, id)
      fn(row)
      touch(row)
    })
    if (!working(this.row(id).status)) {
      this.pricing.delete(id)
      this.masks.get(id)?.()
      this.masks.delete(id)
    }
  }
  get memoryInstalled() {
    return this.host.memory?.() !== false
  }
  get state() {
    const state = this.db.state
    if (this.memoryInstalled) return state
    // Project an inert view; never erase preferences when memory is unplugged.
    // 停用时只隐藏记忆视图，不删除原有数据和选择。
    return { ...state, notes:[], learning:false, team:state.team && {
      ...state.team, personal:[], rooms:state.team.rooms.map(room=>({...room, notes:[], digests:[]}))
    }}
  }
  row(id: string) {
    return find(this.state, id)
  }
  assigned(session: string) {
    return this.state.jobs.find((j) => !j.link && j.session === session && working(j.status))
  }
  verify(job: Job) {
    check(!this.closed, 'disabled')
    if (working(job.status) || job.status === 'waiting') {
      checkAssignment(this.state, job.roleId, job)
      if (isBotRole(job.roleId)) check(withinCeiling(this.state, job.policy?.route ?? job.route), 'route')
    }
    if (job.room && (working(job.status) || job.status === 'waiting')) {
      const room = this.state.team?.rooms.find((r) => r.id === job.room)
      const spaces = this.host.list()
      check(
        room && canRunRoom(this.state, room) &&
          !room.archived &&
          room.active &&
          room.active.id === job.goal &&
          room.active.taskIds.includes(job.id) &&
          job.roleId &&
          room.workers.includes(job.roleId) &&
          room.targets.some((t) => t.id === job.workspace && t.root === job.root) &&
          room.targets.every((t) => spaces.some((w) => w.id === t.id && w.root === t.root)),
        'revoked'
      )
    }
    return available(this.host, job)
  }
  // No event replay or LLM call on restart. Reconcile the original message only.
  // 重启只核对原消息，派单结果不明时交给用户，不能自动重发。
  async recover() {
    this.recovering = true
    try {
      await this.reconcile()
    } finally {
      this.recovering = false
      this.pump()
    }
  }
  async price(id: string) {
    const price = await this.host.pricing?.().catch(() => undefined)
    if (!this.closed && price && this.state.jobs.some((j) => j.id === id && working(j.status)))
      this.pricing.set(id, price)
  }
  private restrict(job: Job, agent: Agent) {
    const policy = job.policy
    if (policy && restricted(policy) && this.host.restrict && !this.masks.has(job.id)) {
      this.masks.set(job.id, this.host.restrict(agent, policy))
    }
  }
  private async reconcile() {
    for (const old of this.state.jobs) {
      if (this.closed) return
      if (!working(old.status) || this.launching.has(old.id)) continue
      try {
        this.verify(old)
        check(old.session && old.message, 'delivery')
        const events = await this.host.events(old.session)
        if (this.closed) return
        const job = this.row(old.id)
        if (!working(job.status)) continue
        this.verify(job)
        await this.price(job.id)
        if (this.closed) return
        this.observe(job.id, events)
        const agent = this.host.agent(old.session)
        if (!working(this.row(job.id).status)) continue
        if (agent && !job.link) this.restrict(job, agent)
        if (agent?.status === 'running' && (receipt(events, old.message) || events.at(-1)?.type !== 'turn/end')) {
          if (job.status === 'stopping') this.stop(job.id)
          continue
        }
        if (agent?.inbox?.nextTurn.some((m) => m.id === old.message)) {
          if (job.status === 'stopping') this.stop(job.id)
          continue
        }
      } catch {
        /* Confirmation required below. */
      }
      if (!this.closed && working(this.row(old.id).status))
        this.change(old.id, (j) => {
          j.status = 'uncertain'
          j.issue = 'delivery'
        })
    }
  }
  pump() {
    if (this.closed || this.recovering) return
    for (const pending of [...this.state.jobs].reverse()) {
      const job = this.row(pending.id)
      if (
        job.status === 'waiting' &&
        job.depends.some((d) => ['failed', 'uncertain', 'cancelled'].includes(this.row(d).status))
      ) {
        this.change(job.id, (j) => {
          j.status = 'draft'
          j.issue = 'dependency'
          delete j.policy
        })
        continue
      }
      if (!ready(this.state, job) || this.merging.has(job.root)) continue
      this.change(job.id, (j) => {
        j.status = 'starting'
      })
      this.launching.add(job.id)
      void this.start(job.id)
        .catch((error) => {
          if (this.closed || !this.state.jobs.some((j) => j.id === job.id && working(j.status))) return
          const current = this.row(job.id)
          if (current.message && current.session) {
            const agent = this.host.agent(current.session)
            if (agent) {
              this.observe(job.id, agent.session.snapshotEvents())
              if (!working(this.row(job.id).status) || agent.status === 'running') return
              agent.inbox?.remove(current.message)
            }
          }
          this.change(job.id, (j) => {
            j.status = j.message ? 'uncertain' : 'failed'
            j.issue = j.message ? 'delivery' : error instanceof Rejected ? error.message : 'dispatch'
          })
        })
        .finally(() => {
          this.launching.delete(job.id)
          this.pump()
        })
    }
  }
  private async start(id: string) {
    const current = () => {
      const j = this.row(id)
      check(j.status === 'starting' && !this.closed, 'changed')
      this.verify(j)
      return j
    }
    const job = current()
    const policy = job.policy!
    const signal = AbortSignal.any([this.lifetime.signal, AbortSignal.timeout(60_000)])
    const resume = job.resumeAfter !== undefined
    const base =
      job.isolated && !resume
        ? await checkout(job.root).catch(() => {
            throw new Rejected('checkout')
          })
        : undefined
    if (base) check(this.host.tree, 'checkout')
    await this.price(id)
    check(!policy.cost || this.pricing.has(id), 'pricing')
    current()
    const session = resume ? job.session! : randomUUID()
    const agent = resume
      ? (this.host.agent(session) ?? (await this.host.restore?.(session)))
      : await this.host.create({ ...job, session }, signal)
    check(agent && agent.id === session && this.host.agent(session) === agent, 'dispatch')
    if (this.closed) return
    this.change(id, (j) => {
      j.session = session
    })
    current()
    check(this.host.local?.(agent, job.tree?.path ?? job.root) !== false, 'checkout')
    if (base) {
      current()
      const tree = await this.host.tree!(agent, base.base, signal).catch((error: unknown) => {
        const code = error && typeof error === 'object' && 'code' in error && error.code
        throw new Rejected(code === 'SANDBOX_PREPARATION_FAILED' ? 'sandbox' : 'checkout')
      })
      current()
      check(tree.baseCommit === base.base && tree.path !== job.root && tree.branch, 'checkout')
      this.change(id, (j) => {
        j.tree = { ...base, path: tree.path, branch: tree.branch }
      })
    }
    if (job.combine && !resume) {
      const parts = job.combine.map((id) => this.row(id))
      const ensure = () => {
        const queued = current()
        check(queued.tree && this.host.local?.(agent, queued.tree.path) !== false, 'checkout')
        for (const p of parts) {
          this.verify(p)
          check(this.row(p.id).revision === p.revision && !p.archived, 'changed')
        }
      }
      const heads = await combine(current(), parts, ensure)
      this.change(id, (j) => {
        j.heads = heads
      })
    }
    const context = this.state.notes
      .filter((n) => !n.skill && n.active && n.workspace === job.workspace && n.root === job.root)
      .slice(0, 4)
      .map((n) => n.title + '\n' + n.body)
    // Dependencies order work. Only same-workspace receipts are included automatically.
    for (const dep of job.depends) {
      const d = this.row(dep)
      check(d.status === 'done', 'dependency')
      if (d.workspace === job.workspace && d.root === job.root && d.result) {
        this.verify(d)
        context.push(d.result.slice(0, 1000))
      }
    }
    const active = current()
    check(this.host.local?.(agent, active.tree?.path ?? active.root) !== false, 'checkout')
    const options = (policy.skills.length || policy.calls?.length) ? await this.host.capabilities?.(agent, signal) : undefined
    current()
    const msg = brief(active, context, policy.skills.filter(id => options?.skills.includes(id)),
      options?.calls.filter(row => allowsCall(policy, row.id)).map(row => row.id))
    signal.throwIfAborted()
    if (resume && agent.status === 'running' && agent.whenIdle) {
      await Promise.race([
        agent.whenIdle(),
        new Promise<never>((_, reject) =>
          signal.addEventListener('abort', () => reject(signal.reason), { once: true })
        ),
      ])
      current()
      check(
        this.host.agent(agent.id) === agent && this.host.local?.(agent, active.tree?.path ?? active.root) !== false,
        'changed'
      )
    }
    check(
      agent.status === 'idle' &&
        !agent.inbox?.nextTurn.length &&
        !agent.inbox?.nextStep.some((m) => !base || m.source?.kind !== 'working-directory'),
      'busy'
    )
    const last = agent.session
      .snapshotEvents()
      .findLast((e) => e.type === 'turn/start' || e.type === 'turn/end' || e.type === 'user/message')
    if (resume) {
      const prior = this.row(job.parent!)
      this.verify(prior)
      check(
        !prior.archived &&
          !prior.merged &&
          prior.end === job.resumeAfter &&
          last?.type === 'turn/end' &&
          last.seq === prior.end,
        'changed'
      )
    } else check(!last, 'busy')
    const selection = agent.model.current()
    check(selection && (!policy.route || sameRoute(selection, policy.route)), 'route')
    if (resume) check(selection.reasoningEffort === policy.route?.reasoningEffort, 'route')
    this.restrict(active, agent)
    this.change(id, (j) => {
      j.message = msg.id
      j.status = 'running'
      j.route = { ...selection }
    })
    await this.host.send(agent, msg)
  }
  observe(id: string, events: Parameters<typeof receipt>[0], ended = false) {
    const job = this.row(id)
    if (this.closed || !working(job.status) || !job.message) return
    const segment = receipt(events, job.message)
    if (!segment) {
      // A rejection during pre-step ends the turn before the user event exists.
      if (ended && !job.link && job.session) {
        this.host.agent(job.session)?.inbox?.remove(job.message)
        this.change(id, (j) => {
          j.status = j.status === 'stopping' ? 'cancelled' : 'failed'
          j.issue ??= 'turn'
        })
        this.pump()
      }
      return
    }
    const stats = meter(segment.slice, this.host.service, this.pricing.get(id))
    const config = segment.slice.findLast((e) => e.type === 'request/header')?.data.header.config
    const previous = job.meter
    if (
      !segment.outcome &&
      job.steps === stats.steps &&
      previous?.requests === stats.meter.requests &&
      previous.total === stats.meter.total &&
      previous.unknown === stats.meter.unknown &&
      previous.cost === stats.meter.cost &&
      job.executedRoute?.model === config?.model &&
      job.executedRoute?.provider === config?.provider &&
      job.executedRoute?.reasoningEffort === config?.reasoningEffort
    )
      return
    this.change(id, (j) => {
      Object.assign(j, stats)
      j.start = segment.start
      // DSH omits adapter-default effort from the next selection, but includes it in request telemetry.
      // 宿主把默认思考级别写入请求记录，下一步模型选择仍保留为未指定。
      if (config)
        j.executedRoute = { provider: config.provider, model: config.model, reasoningEffort: config.reasoningEffort }
      if (segment.outcome) {
        j.status =
          j.status === 'stopping'
            ? 'cancelled'
            : segment.outcome === 'completed' && !!segment.result && !j.issue
              ? 'review'
              : 'failed'
        j.end = segment.end
        j.result = segment.result
        if (j.status === 'failed') j.issue ??= 'turn'
      }
    })
    if (segment.outcome) this.pump()
  }
  step(agent: Agent, model: Route, messages: readonly { id?: string }[]) {
    const job = this.assigned(agent.id)
    if (!job) return true
    try {
      this.verify(job)
      check(!job.issue && job.message && job.policy && job.status === 'running', 'busy')
      const part = receipt(agent.session.snapshotEvents(), job.message)
      if (part?.outcome) {
        this.observe(job.id, agent.session.snapshotEvents())
        return true
      }
      check(!part?.interrupted && this.host.local?.(agent, job.tree?.path ?? job.root) !== false, 'changed')
      check(part || messages.some((m) => m.id === job.message), 'changed')
      check(job.route && sameRoute(model, job.route) && model.reasoningEffort === job.route.reasoningEffort, 'route')
      if (part) this.observe(job.id, agent.session.snapshotEvents())
      const current = this.row(job.id)
      check(allowsStep(current) && (!job.policy.cost || this.host.pricing), 'budget')
      return true
    } catch (error) {
      if (!this.closed)
        this.change(job.id, (j) => {
          j.issue = error instanceof Rejected ? error.message : 'changed'
        })
      return false
    }
  }
  guard(agent: Agent, name: string, nested = false) {
    const job = this.assigned(agent.id)
    if (!job) return
    try {
      this.verify(job)
      if (
        !this.closed &&
        !job.issue &&
        job.policy &&
        job.status === 'running' &&
        this.host.local?.(agent, job.tree?.path ?? job.root) !== false &&
        (nested || permitted(job.policy, name))
      )
        return
    } catch {
      /* Deny on changed authorization. */
    }
    return 'Tool unavailable for this assignment.'
  }
  stop(id: string) {
    const j = this.row(id)
    check(!j.archived && !['cancelled', 'done', 'review'].includes(j.status), 'changed')
    if (j.link || !j.session || !j.message || !working(j.status)) {
      this.change(id, (x) => {
        x.status = 'cancelled'
      })
    } else {
      this.change(id, (x) => {
        x.status = 'stopping'
      })
      const a = this.host.agent(j.session)
      if (!a) {
        this.change(id, (x) => {
          x.status = 'uncertain'
          x.issue = 'delivery'
        })
        this.pump()
        return
      }
      for (const m of [...(a.inbox?.nextTurn ?? []), ...(a.inbox?.nextStep ?? [])])
        if (m.id === j.message) a.inbox?.remove(m.id)
      const part = receipt(a.session.snapshotEvents(), j.message)
      if (part?.outcome) this.observe(id, a.session.snapshotEvents())
      else if (part && !part.interrupted && a.status === 'running') a.cancel({ kind: 'user' }, { keepInbox: true })
      else if (a.status === 'idle')
        this.change(id, (x) => {
          x.status = 'cancelled'
        })
    }
    this.pump()
  }
  async merge(job: Job, head: string) {
    check(!this.merging.has(job.root), 'busy')
    this.merging.add(job.root)
    try {
      await integrate(job, head, () => {
        const j = this.row(job.id)
        this.verify(j)
        return (
          j.revision === job.revision &&
          !this.state.jobs.some(
            (x) => x.parent === j.id && x.resumeAfter !== undefined && (x.message || x.status === 'waiting')
          ) &&
          !this.host.busy(job.root) &&
          !this.state.jobs.some((x) => x.root === job.root && working(x.status))
        )
      })
      if (!this.closed)
        this.change(job.id, (j) => {
          j.merged = head
        })
    } finally {
      this.merging.delete(job.root)
      this.pump()
    }
  }
  refresh() {
    return (this.refreshing ??= this.sync().finally(() => {
      this.refreshing = undefined
    }))
  }
  private async sync() {
    let failed = false
    const spaces = this.host.list()
    const subs = this.state.repos.filter((sub) => spaces.some((w) => w.id === sub.workspace && w.root === sub.root))
    const batches = await Promise.all(
      [...new Set(subs.map((s) => s.repo))].map(async (repo) => {
        try {
          const items = await this.readIssues(repo, this.lifetime.signal)
          return subs.filter((s) => s.repo === repo).flatMap((sub) => items.map((item) => ({ ...item, ...sub })))
        } catch {
          failed = true
          return []
        }
      })
    )
    const rows = batches.flat()
    if (this.closed) return
    this.db.update((state) => {
      for (const item of rows) {
        if (
          !state.repos.some((s) => s.repo === item.repo && s.workspace === item.workspace && s.root === item.root) ||
          state.jobs.some(
            (j) => j.source === item.source && j.workspace === item.workspace && j.root === item.root
          ) ||
          state.jobs.length >= limits.jobs
        )
          continue
        state.jobs.unshift({
          id: randomUUID(),
          workspace: item.workspace,
          root: item.root,
          source: item.source,
          title: clean(item.title),
          brief: item.source,
          depends: [],
          status: 'draft',
          created: Date.now(),
          updated: Date.now(),
          revision: 1,
          isolated: false,
        })
      }
      state.checked = Date.now()
      state.githubError = failed
    })
  }
  dispose() {
    this.closed = true
    this.lifetime.abort()
    for (const job of this.state.jobs) {
      if (job.link || !job.session || !job.message || !working(job.status)) continue
      const agent = this.host.agent(job.session)
      if (!agent) continue
      const message = job.message
      const part = receipt(agent.session.snapshotEvents(), message)
      const queued = agent.inbox?.nextTurn.some((m) => m.id === message)
      agent.inbox?.remove(message)
      if (agent.status === 'running' && !queued && !part?.outcome && !part?.interrupted) {
        // DSH restores a claimed message if cancellation precedes step/start.
        // 取消发生在步骤开始前时，宿主会退回该消息，只清理本任务的那条。
        agent.cancel({ kind: 'user' }, { keepInbox: true })
        if (!part)
          void agent
            .whenIdle?.()
            .then(() => agent.inbox?.remove(message))
            .catch(() => {})
      }
    }
    for (const release of this.masks.values()) release()
    this.masks.clear()
    this.db.close()
  }
}
