import { AsyncLocalStorage } from 'node:async_hooks'
import { guardDeletion } from '../usage/deletion.ts'
import { deleteChecked, nativeDeletion, scheduledBindings } from './session-deletion.ts'
import { randomUUID } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import type { SessionId, SessionHeader } from '@deepseek-ai/dsh-session'
import type { SessionPersistenceSnapshot } from '@deepseek-ai/dsh-session-persistence'
import type {} from '@deepseek-ai/dsh-workspace'
import { usageSync } from '../usage/history.ts'
import { digest, type UsageLedger } from '../usage/ledger.ts'
import type { ArchiveList, ArchivedRow, BatchResult, DeletionPreview, Issue } from './contracts.ts'

export class ArchiveError extends Error {
  constructor(readonly issue: Issue) { super(issue) }
}

type Snapshot = Map<SessionId, SessionPersistenceSnapshot>
type TitleCache = {
  getProjectionsFromCache(header: SessionHeader, keys: ['title'], options: { acceptLowerFormatVersion: true }): {
    values: { title?: string | null }
  } | undefined
}
type Plan = {
  ticket: string
  expires: number
  groups: Map<SessionId, SessionId[]>
  revisions: Map<SessionId, SessionPersistenceSnapshot['revision']>
  archived: Set<SessionId>
  bindings: Map<string, SessionId>
}

// Match the host's deletion set. A rewind also names its parent, but survives.
// 跟随宿主删除范围，回退会话也有父标识，但必须保留。
export function deletionGroups(selected: SessionId[], headers: Map<SessionId, SessionHeader>) {
  const children = new Map<SessionId, SessionId[]>()
  for (const {id, parentSession, origin} of headers.values()) {
    if (!parentSession || (origin !== 'side' && origin !== 'subagent')) continue
    const list = children.get(parentSession) ?? []
    list.push(id)
    children.set(parentSession, list)
  }
  const groups = new Map<SessionId, SessionId[]>()
  const covered = new Set<SessionId>()
  for (const id of selected) {
    if (covered.has(id)) continue
    const ids = [id], seen = new Set(ids)
    for (const parent of ids) {
      for (const child of children.get(parent) ?? []) {
        if (seen.has(child)) throw new ArchiveError('changed')
        covered.add(child)
        groups.delete(child)
        seen.add(child)
        ids.push(child)
      }
    }
    groups.set(id, ids)
  }
  return groups
}

export class ArchiveManager {
  private plan?: Plan
  private running = false
  private lifetime = new AbortController()
  dispose() {
    this.lifetime.abort()
    this.plan = undefined
    this.titles.clear()
  }
  private checkOpen() {
    if (this.lifetime.signal.aborted) throw new ArchiveError('changed')
  }
  private deleting?: Plan['revisions']
  private titles = new Map<SessionId, { revision: SessionPersistenceSnapshot['revision']; title?: string }>()
  constructor(private readonly ctx: Context, private readonly ledger: () => UsageLedger,
    private readonly release?: (id: SessionId, session: object) => Promise<boolean> | undefined) {}

  // The registry serializes deletions separately from restores. Refuse a restore
  // of these exact sessions while the host stops and locks them.
  // 宿主的恢复和删除使用不同队列。删除期间只阻止同一组会话被并发恢复。
  beforeRestore(id: SessionId) {
    if (this.deleting?.has(id)) throw new ArchiveError('busy')
  }

  // Cold sessions can have no summary projection yet. Read the last logged
  // title only on cache misses, without loading a live session or saving text.
  // 冷会话可能还没有标题投影。只在未命中缓存时读取最新标题，不激活会话或持久化文本。
  private async title({header, revision}: SessionPersistenceSnapshot) {
    const cached = this.titles.get(header.id)
    if (cached?.revision === revision) return cached.title
    const projections = this.ctx.get('sessionProjections') as TitleCache | undefined
    const summary = projections?.getProjectionsFromCache(header, ['title'], { acceptLowerFormatVersion: true })
    if (summary?.values.title) return summary.values.title
    const handle = await this.ctx.sessionPersistence.open(header.id, 'read')
    let title: string | undefined
    try {
      for (let offset = 0;;) {
        this.checkOpen()
        const { events } = await handle.read(offset, 256)
        if (!events.length) break
        for (const event of events as readonly {type:string; data:unknown}[]) {
          if (event.type !== 'session/title') continue
          const data = event.data
          if (data && typeof data === 'object' && 'title' in data && typeof data.title === 'string') title = data.title
        }
        offset += events.length
      }
    } finally { await handle.close() }
    this.checkOpen()
    this.titles.set(header.id, { revision, title })
    return title
  }

  private async row(id: SessionId, entry?: SessionPersistenceSnapshot): Promise<ArchivedRow> {
    this.checkOpen()
    const project = this.ctx.workspaceRegistry.resolveBySession(id)
    const header = entry?.header
    const title = entry && await this.title(entry).catch(() => undefined)
    return { id, title, project: project?.title, projectId: project?.id, createdAt: header?.createdAt, origin: header?.origin }
  }

  async list(): Promise<ArchiveList> {
    this.checkOpen()
    const {sessionPersistence, workspaceRegistry} = this.ctx
    const sessions = new Map((await sessionPersistence.list()).map(s => [s.header.id, s]))
    const archived = new Set(workspaceRegistry.archivedSessionIds)
    for (const key of this.titles.keys()) if (!archived.has(key)) this.titles.delete(key)
    const rows: ArchivedRow[] = []
    for (const id of archived) rows.push(await this.row(id, sessions.get(id)))
    return {
      rows: rows.sort((a,b) => (b.createdAt ?? 0) - (a.createdAt ?? 0)),
      canDelete: sessionPersistence.capabilities().delete,
    }
  }

  private validate(ids: unknown): SessionId[] {
    this.checkOpen()
    const archived = new Set<string>(this.ctx.workspaceRegistry.archivedSessionIds)
    if (!Array.isArray(ids) || !ids.length || new Set(ids).size !== ids.length ||
      !ids.every(id => typeof id === 'string' && archived.has(id))) throw new ArchiveError('changed')
    return ids as SessionId[]
  }

  private async inspect(ids: SessionId[]) {
    if (!this.ctx.sessionPersistence.capabilities().delete) throw new ArchiveError('unsupported')
    const sessions = await this.ctx.sessionPersistence.list()
    const stored = new Map(sessions.map(s => [s.header.id,s]))
    const headers = new Map(sessions.map(s => [s.header.id,s.header]))
    for (const live of this.ctx.get('sessions')?.list() ?? []) headers.set(live.header.id, live.header)
    const groups = deletionGroups(this.validate(ids), headers)
    const revisions: Snapshot = new Map()
    for (const [root, members] of groups) {
      const header = headers.get(root)
      if (header?.origin === 'subagent' && header.parentSession && headers.has(header.parentSession)) throw new ArchiveError('changed')
      for (const id of members) {
        const entry = stored.get(id)
        if (!entry) throw new ArchiveError('saveFailed')
        revisions.set(id,entry)
        const activity = await this.ctx.waterfall('workspace/session-activity', { sessionId: id }, async () => [])
        if (activity.length) throw new ArchiveError('busy')
      }
    }
    this.validate(ids)
    return { groups, revisions }
  }

  private async preserve(revisions: Snapshot) {
    this.checkOpen()
    try {
      const ledger = this.ledger()
      const failed = await usageSync(this.ctx.sessionPersistence, ledger, undefined, undefined, this.lifetime.signal)([...revisions.values()])
      this.checkOpen()
      if (failed) throw new ArchiveError('saveFailed')
      return ledger.totals([...revisions.keys()].map(digest))
    } catch { this.checkOpen(); throw new ArchiveError('saveFailed') }
  }

  private async bindingsFor(revisions: Snapshot, plan?: Plan) {
    const bindings = await scheduledBindings(this.ctx)
    if (!bindings) throw new ArchiveError('scheduleUnavailable')
    for (const [id, target] of bindings) {
      if (!revisions.has(target)) bindings.delete(id)
      else if (plan && plan.bindings.get(id) !== target) throw new ArchiveError('changed')
    }
    return bindings
  }

  private async preview(ids: SessionId[]): Promise<DeletionPreview> {
    const {groups, revisions} = await this.inspect(ids)
    const archived = new Set(this.ctx.workspaceRegistry.archivedSessionIds.filter(id => revisions.has(id)))
    const versions = new Map([...revisions].map(([id, item]) => [id, item.revision]))
    const totals = await this.preserve(revisions)
    const selected = new Set(ids)
    const related: ArchivedRow[] = []
    for (const [id, entry] of revisions) if (!selected.has(id)) related.push(await this.row(id, entry))
    const bindings = await this.bindingsFor(revisions)
    const ticket = randomUUID()
    this.validate(ids)
    this.plan = { ticket, groups, archived, bindings, expires: Date.now()+120000, revisions: versions }
    return { ticket, related, selected: ids.length, schedules: bindings.size, ...totals }
  }

  // DSH collects the actual subtree inside its queue, then acquires every lock
  // before deleting the first child. Check the locked set, not another preview.
  // 宿主在队列内重新收集子树，拿齐锁后才删除。以实际持锁集合为准。
  private async deleteConfirmed(root: SessionId, revisions: Snapshot, plan: Plan) {
    const { sessionPersistence, workspaceRegistry } = this.ctx
    if (typeof sessionPersistence.reserveDeletion !== 'function') throw new ArchiveError('unsupported')
    const scope = new AsyncLocalStorage<boolean>()
    const held = new Set<SessionId>()
    // Stop before the first deletion. Do not split a group already being committed.
    // 首次删除前检查停用状态，已经开始提交的一组会话交由宿主完成。
    const verify = () => {
      this.checkOpen()
      const archived = new Set(workspaceRegistry.archivedSessionIds)
      if (held.size !== revisions.size || [...held].some(key => archived.has(key) !== plan.archived.has(key)))
        throw new ArchiveError('changed')
    }
    let verified = false
    const off = guardDeletion(sessionPersistence, async id => {
      if (!scope.getStore()) return
      const expected = revisions.get(id)
      if (!expected || held.has(id) || (await sessionPersistence.stat(id))?.revision !== plan.revisions.get(id))
        throw new ArchiveError('changed')
      held.add(id)
      if (held.size === revisions.size) await this.bindingsFor(revisions, plan)
      return () => {
        if (verified) return
        verify()
        verified = true
      }
    })
    try {
      return await scope.run(true, () => deleteChecked(workspaceRegistry, root, verify))
    } finally { off(); scope.disable() }
  }

  private async remove(plan: Plan): Promise<BatchResult> {
    const completed: SessionId[] = []
    const registry = this.ctx.workspaceRegistry
    let skipped: 'locked' | 'unreleased' | undefined
    for (const [root, members] of plan.groups) {
      try {
        const { revisions } = await this.inspect([root])
        if (revisions.size !== members.length || members.some(id =>
          !revisions.has(id) || revisions.get(id)!.revision !== plan.revisions.get(id))) throw new ArchiveError('changed')
        await this.preserve(revisions)
        for (const [id, entry] of revisions) {
          if ((await this.ctx.sessionPersistence.stat(id))?.revision !== entry.revision) throw new ArchiveError('changed')
        }
        const archived = new Set(registry.archivedSessionIds)
        if (members.some(id => archived.has(id) !== plan.archived.has(id))) throw new ArchiveError('changed')
        await this.bindingsFor(revisions, plan)
        // Release only idle archived writers after confirmation and usage capture.
        // DSH still acquires all locks and rechecks revisions before deleting anything.
        // 仅确认且保存用量后才释放空闲归档会话。删除前仍由宿主获取全部锁并核对版本。
        for (const id of members) {
          this.checkOpen()
          if (!archived.has(id) || revisions.get(id)?.header.origin === 'subagent') continue
          const live = this.ctx.get('sessions')?.get(id)
          if (!live) continue
          if (nativeDeletion(registry)) {
            const agent = this.ctx.get('agents')?.get(id)
            if (agent?.session !== live || agent.status !== 'idle') throw new ArchiveError('unreleased')
          } else if (!await this.release?.(id, live) || this.ctx.get('sessions')?.get(id))
            throw new ArchiveError('unreleased')
        }
        this.checkOpen()
        completed.push(...await this.deleteConfirmed(root, revisions, plan))
      } catch (error) {
        // DSH can remove a child before another member fails. Reconcile only
        // confirmed removals and leave the remaining roots for a fresh preview.
        // 宿主可能仅删掉部分子会话。只统计确认消失的条目，剩余会话需要重新预览。
        for (const id of members) {
          if (await this.ctx.sessionPersistence.stat(id).catch(() => null) === undefined) completed.push(id)
        }
        if (error instanceof ArchiveError && error.issue === 'unreleased') {
          skipped = 'unreleased'
          continue
        }
        if (error instanceof Error && error.name === 'SessionAlreadyOwnedError') {
          skipped ??= 'locked'
          continue
        }
        return { completed, issue: error instanceof ArchiveError ? error.issue : 'failed' }
      }
    }
    return skipped ? { completed, issue: skipped } : { completed }
  }

  async run(action: 'restore' | 'preview' | 'delete', ids: unknown, ticket?: unknown) {
    this.checkOpen()
    if (this.running) throw new ArchiveError('busy')
    this.running = true
    const plan = this.plan
    this.plan = undefined
    try {
      if (action === 'delete') {
        if (!plan || plan.ticket !== ticket || plan.expires < Date.now()) throw new ArchiveError('changed')
        this.deleting = plan.revisions
        this.validate([...plan.archived])
        return await this.remove(plan)
      }
      const selected = this.validate(ids)
      if (action === 'preview') return await this.preview(selected)
      const completed = []
      for (const id of selected) {
        try {
          this.checkOpen()
          await this.ctx.workspaceRegistry.unarchiveSession(id)
          completed.push(id)
        } catch { return {completed, issue: 'failed'} }
      }
      return {completed}
    } finally { this.deleting = undefined; this.running = false }
  }
}
