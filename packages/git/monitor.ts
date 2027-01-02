import { randomUUID } from 'node:crypto'
import { LineSummaries, type LineSummary, type NewFileCounts } from './summary.ts'
import { PathJournal, maxPaths, reconcileMs, touches } from './paths.ts'
import { RefreshGate } from './cache.ts'
import { branches, history, status, WorktreeStatus, type Git, type Metadata } from './repository.ts'
import type { Revision, SyncOptions, Update } from './contracts.ts'
import { watchCheckout, type Kind } from './watch.ts'

const idleMs = 5000
const leaseMs = 45_000
type Snapshot = Awaited<ReturnType<typeof status>>

// One producer per worktree. Each long poll carries its last revision, so
// events during a status read, a confirmation or a reconnect are retained.
// 每棵工作树共用一个生产者。客户端携带上次版本，查询或弹窗期间的变化不会漏掉。
export class Monitor {
  private gate: RefreshGate
  private pending = new Set<Kind>()
  private journal = new PathJournal()
  private batch = new Map<string, boolean>()
  private rows = new WorktreeStatus()
  private rowsAt?: Revision
  private sweepTimer?: NodeJS.Timeout
  private lastSummary?: { context: string; at: Revision; summary: LineSummary }
  private subscribers = new Set<() => void>()
  private fetchUsers = 0
  private stopWatching: () => void
  private lifetime = new AbortController()
  private revision: Revision = { id: randomUUID(), work: 0, refs: 0, head: 0, warning: 0, sweep: 0 }
  private partial = false
  private fetchFailed = false
  private idle?: NodeJS.Timeout
  private users = 0
  private reading?: Promise<Snapshot>
  private fetchTimer?: NodeJS.Timeout
  private fetching?: AbortController
  private lastFetch = Date.now()
  private snapshot?: Promise<Snapshot>
  private localBranches?: Promise<string[]>
  private log = new Map<string, ReturnType<typeof history>>()
  private summaries = new LineSummaries()
  private git: Git
  constructor(
    public info: Metadata,
    private options: () => SyncOptions,
    runner: (signal: AbortSignal) => Git,
    private fetch: (info: Metadata, signal: AbortSignal) => Promise<void>,
    private expire: () => void,
    observe = watchCheckout,
  ) {
    this.git = runner(this.lifetime.signal)
    this.gate = new RefreshGate(
      () => this.options().refreshSeconds * 1000,
      () => this.flush(),
    )
    this.stopWatching = observe(
      info,
      (kind, path, renamed) => this.change(kind, path, renamed),
      () => {
        if (!this.partial) {
          this.partial = true
          this.notice()
        }
      },
    )
    this.sweepTimer = setInterval(() => this.reconcile(), reconcileMs)
    this.sweepTimer.unref()
    this.touch()
  }
  private reconcile() {
    if (!this.users && !this.subscribers.size) return
    // A periodic reconciliation is not proof of a change. Wake only the lightweight projections.
    // 周期校对只使摘要和状态缓存失效，本身不构成变更通知。
    this.revision = { ...this.revision, sweep: this.revision.sweep + 1 }
    this.snapshot = undefined
    this.log.clear()
    this.localBranches = undefined
    this.wake()
  }
  private paths(from: Revision | undefined, to: Revision) {
    if (!from || this.partial || from.sweep !== to.sweep || from.id !== to.id) return
    return this.journal.since(from.work, to.work)
  }
  get update(): Update {
    return { revision: this.revision, partial: this.partial, fetchFailed: this.fetchFailed }
  }
  private wake() {
    for (const fn of [...this.subscribers]) fn()
  }
  private notice() {
    this.revision = { ...this.revision, warning: this.revision.warning + 1 }
    this.wake()
  }
  private flush() {
    const changes = this.pending
    const refs = changes.has('refs') || changes.has('head')
    this.revision = {
      ...this.revision,
      work: this.revision.work + 1,
      refs: this.revision.refs + Number(refs),
      head: this.revision.head + Number(refs || changes.has('upstream') || changes.has('index')),
    }
    if (changes.size === 1 && changes.has('files') && this.batch.size <= maxPaths) {
      // Windows also reports a parent directory timestamp for each child creation.
      // Keep real directory moves, but do not let timestamps widen a scoped read.
      // Windows 创建文件时还会上报父目录时间戳。保留真实的目录改名，避免扩大全量读取范围。
      const paths = [...this.batch.keys()]
      for (const [path, renamed] of this.batch) {
        if (!renamed && paths.some((p) => p.startsWith(path + '/'))) continue
        this.journal.record(this.revision.work, path)
      }
    } else this.journal.invalidate(this.revision.work)
    this.batch.clear()
    this.snapshot = undefined
    if (refs) this.localBranches = undefined
    if (refs || changes.has('upstream')) this.log.clear()
    changes.clear()
    this.wake()
  }
  private queue(kind: Kind, path = '', renamed = false) {
    if (kind === 'files' && this.batch.size <= maxPaths) this.batch.set(path, renamed || !!this.batch.get(path))
    this.pending.add(kind)
  }
  change(kind: Kind, path?: string, renamed?: boolean) {
    this.queue(kind, path, renamed)
    this.gate.schedule()
  }
  written(kind: Kind, path?: string) {
    this.queue(kind, path)
    this.gate.now()
  }
  unaffected(from: Revision | undefined, path: string) {
    const paths = this.paths(from, this.revision)
    return !!paths && !touches(paths, path)
  }
  async during<T>(request: () => Promise<T>) {
    this.users++
    clearTimeout(this.idle)
    try {
      return await request()
    } finally {
      this.users--
      this.touch()
    }
  }
  touch() {
    clearTimeout(this.idle)
    if (!this.users && !this.subscribers.size && !this.lifetime.signal.aborted) {
      this.idle = setTimeout(() => {
        this.expire()
        this.dispose()
      }, idleMs)
      this.idle.unref()
    }
  }
  async status(force = false) {
    if (force) {
      this.snapshot = undefined
      this.rowsAt = undefined
      this.localBranches = undefined
      this.log.clear()
    }
    // An invalidation during a slow read queues at most one new snapshot.
    // 慢查询期间收到变更时，等上一次结束后合并补读，避免并行扫描。
    while (!this.snapshot && this.reading) await this.reading.catch(() => {})
    this.lifetime.signal.throwIfAborted()
    if (this.snapshot) return this.snapshot
    const at = this.revision
    const result =
      (this.reading =
      this.snapshot =
        this.rows.read(this.git, force ? undefined : this.paths(this.rowsAt, at)).then((rows) => {
          this.rowsAt = at
          return rows
        }))
    try {
      return await result
    } catch (e) {
      if (this.snapshot === result) this.snapshot = undefined
      throw e
    } finally {
      this.reading = undefined
    }
  }
  summary(
    context: string,
    at: Revision,
    load: (
      git: Git,
      files: NewFileCounts,
      signal: AbortSignal,
      prior?: { paths: string[]; summary: LineSummary },
    ) => Promise<LineSummary>,
  ) {
    return this.summaries.read(JSON.stringify([context, at.work, at.sweep]), async (files) => {
      const old = this.lastSummary
      // A truncated listing cannot tell which omitted files still exist.
      // 列表截断后，局部增量无法判断之前漏计的文件是否还存在。
      const paths = old?.context === context && !old.summary.untracked?.overflow && this.paths(old.at, at)
      const summary = await load(
        this.git,
        files,
        this.lifetime.signal,
        old && paths ? { paths, summary: old.summary } : undefined,
      )
      this.lastSummary = { at, context, summary }
      return summary
    })
  }
  async branches() {
    const result = (this.localBranches ??= branches(this.git))
    try {
      return await result
    } catch (e) {
      if (this.localBranches === result) this.localBranches = undefined
      throw e
    }
  }
  async history(offset: number | undefined, headOnly = false) {
    const { head } = await this.status()
    const key = JSON.stringify([head, offset ?? 0, headOnly])
    let result = this.log.get(key)
    if (!result) {
      result = history(this.git, offset, headOnly, head === '(initial)')
      if (this.log.size >= 4) this.log.delete(this.log.keys().next().value!)
      this.log.set(key, result)
    }
    try {
      return await result
    } catch (e) {
      if (this.log.get(key) === result) this.log.delete(key)
      throw e
    }
  }
  configure() {
    this.gate.adjust()
    if (!this.options().autoFetch) {
      this.fetching?.abort()
      if (this.fetchFailed) {
        this.fetchFailed = false
        this.notice()
      }
    }
    this.lastFetch = Date.now()
    this.scheduleFetch()
  }
  private scheduleFetch() {
    clearTimeout(this.fetchTimer)
    const options = this.options()
    if (
      !options.autoFetch ||
      !this.fetchUsers ||
      !this.info.upstream ||
      !this.info.branch ||
      this.fetching ||
      this.lifetime.signal.aborted
    )
      return
    const delay = this.lastFetch + options.fetchMinutes * 60_000 - Date.now()
    this.fetchTimer = setTimeout(() => void this.runFetch(), Math.max(1, delay))
    this.fetchTimer.unref()
  }
  private async runFetch() {
    if (!this.fetchUsers || this.fetching || !this.options().autoFetch) return
    const controller = (this.fetching = new AbortController())
    const signal = AbortSignal.any([this.lifetime.signal, controller.signal])
    let failure = false
    try {
      await this.fetch(this.info, signal)
      // Remote ref notifications normally arrive from the OS. Avoid scanning
      // clean checkouts on each successful fetch when nothing changed.
      // 上游引用实际变动时系统会通知。监听不完整时才额外复查。
      if (this.partial && !signal.aborted) this.change('upstream')
    } catch {
      failure = true
    } finally {
      this.fetching = undefined
      this.lastFetch = Date.now()
      if (!signal.aborted && failure !== this.fetchFailed) {
        this.fetchFailed = failure
        this.notice()
      }
      this.scheduleFetch()
    }
  }
  async wait(since: Revision | undefined, signal: AbortSignal, allowFetch = true): Promise<Update> {
    signal.throwIfAborted()
    if (
      !since ||
      since.id !== this.revision.id ||
      since.work !== this.revision.work ||
      since.sweep !== this.revision.sweep ||
      since.warning !== this.revision.warning
    )
      return this.update
    const stop = AbortSignal.any([this.lifetime.signal, signal, AbortSignal.timeout(leaseMs)])
    if (!stop.aborted)
      await new Promise<void>((resolve) => {
        const finish = () => {
          this.subscribers.delete(finish)
          stop.removeEventListener('abort', finish)
          if (allowFetch && --this.fetchUsers === 0) clearTimeout(this.fetchTimer)
          if (!this.subscribers.size) this.touch()
          resolve()
        }
        clearTimeout(this.idle)
        this.subscribers.add(finish)
        stop.addEventListener('abort', finish, { once: true })
        // Environment badges only follow local changes. They never start a network fetch.
        // 环境面板只观察本地变化，不单独触发远端查询。
        if (allowFetch && ++this.fetchUsers === 1) this.scheduleFetch()
      })
    return this.update
  }
  dispose() {
    this.lifetime.abort()
    this.fetching?.abort()
    this.gate.cancel()
    clearInterval(this.sweepTimer)
    clearTimeout(this.idle)
    clearTimeout(this.fetchTimer)
    this.stopWatching()
  }
}
