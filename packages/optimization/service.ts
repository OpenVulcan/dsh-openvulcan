import { SESSION_FORMAT_VERSION, KNOWN_SESSION_EVENT_TYPES } from '@deepseek-ai/dsh-session'
import { createHash, randomUUID } from 'node:crypto'
import { Worker } from 'node:worker_threads'
import type { Context } from '@deepseek-ai/cordis'
import type { SessionHeader, SessionId } from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-session-persistence'
import type {} from '@deepseek-ai/dsh-workspace'
import { batchLimit, type Progress, type Reply, type Listing, type SessionRow, type Update } from './contracts.ts'
import { inventory, jsonlCompression, jsonlRoot, type Compression } from './inventory.ts'
import { workerLimits, type Source } from './reader.ts'
import { eligible, removeEmpty, type Candidate } from './cleanup.ts'
import { HistoryEditor, protectedHistory } from './editor.ts'

type Titles = {
  getProjectionsFromCache(header: SessionHeader, keys: ['title'], options: { acceptLowerFormatVersion: true }): {
    values: { title?: string | null }
  } | undefined
}
export type Task = { key: string; source?: Source }
const idleTimeoutMs = 10_000
interface Job {
  ticket: string
  keys: string[]
  worker?: Worker
  detach?: () => void
  timeout: NodeJS.Timeout
  updates: Update[]
  progress?: Progress
  wake?: () => void
  done: boolean
}

export class AnalysisService {
  private sources = new Map<string,Source>()
  private candidates = new Map<string,Candidate>()
  private removing?: AbortController
  private deleting?: SessionId
  private listing?: { controller: AbortController; readers: number; promise: Promise<Listing> }
  private job?: Job
  private closed = false

  private readonly editor: HistoryEditor
  constructor(private readonly ctx: Context) { this.editor=new HistoryEditor(ctx) }

  private async list(root: string, signal: AbortSignal, compression: Compression): Promise<Listing> {
    const {workspaceRegistry} = this.ctx
    const {items,skippedProjects} = await inventory(root,signal,compression)
    signal.throwIfAborted()
    const live = new Map((this.ctx.get('sessions')?.list() ?? []).map(session=>[session.header.id,session]))
    for (const {header} of live.values()) {
      if (!items.has(header.id)) items.set(header.id,{
        id:header.id,header,created:header.createdAt,unavailable:'unwritten',
      })
    }
    const archived = new Set(workspaceRegistry.archivedSessionIds)
    const cache = this.ctx.get('sessionProjections') as Titles | undefined
    const sources = new Map<string,Source>()
    const empty = await eligible(this.ctx,items,skippedProjects,live)
    const candidates = new Map<string,Candidate>()
    const protectedLog=protectedHistory(this.ctx,items,skippedProjects)
    const rows = Array.from(items.values(),({id,header,created,source,setupCount,disk,backup,partialDisk,currentDisk,unavailable}): SessionRow => {
      const workspace = workspaceRegistry.resolveBySession(id as SessionId)
      const isArchived = archived.has(id as SessionId)
      const session = live.get(id as SessionId)
      const blank = setupCount!==undefined && (!session || session.seq===setupCount)
      const candidate = typeof empty==='string' ? undefined : empty.get(id)
      const key = createHash('sha256').update(JSON.stringify([id,source?.revision,source?.path,source?.backupRevision,
        candidate && [workspace?.id,isArchived,!!session]])).digest('hex')
      if (source) {
        sources.set(key,source)
        if (candidate) candidates.set(key,candidate)
      }
      const title = header && cache?.getProjectionsFromCache(header,['title'],{acceptLowerFormatVersion:true})?.values.title
      return {
        id,key,project:workspace?.title,blank,detached:blank && !workspace,removable:!!candidate,backup,locked:protectedLog(id),
        archived:isArchived,title:title?.slice(0,160),created,disk,partialDisk,currentDisk,unavailable,
      }
    })
    if (!this.closed) {
      this.sources = sources
      this.candidates = candidates
    }
    rows.sort((a,b) => (b.disk ?? -1) - (a.disk ?? -1) || b.created - a.created)
    return {rows,skippedProjects,cleanupIssue:typeof empty==='string'?empty:undefined}
  }

  beforeRestore(id: SessionId) {
    if (this.deleting===id) throw new Error('Empty session removal in progress.')
  }

  private async remove(input: unknown, signal?: AbortSignal) {
    if (this.job || this.listing) return {issue:'busy'} as const
    if (!Array.isArray(input) || !input.length || input.length>batchLimit ||
        !input.every(k=>typeof k==='string' && /^[a-f0-9]{64}$/.test(k)) || new Set(input).size!==input.length)
      return {issue:'changed'} as const
    const backend = this.ctx.sessionPersistence
    const root = jsonlRoot(backend.persistenceId)
    const mode = root && jsonlCompression(backend)
    if (!root || !mode) return {issue:'unsupported'} as const
    const controller = this.removing = new AbortController()
    const stop = signal ? AbortSignal.any([controller.signal,signal]) : controller.signal
    const removed: string[] = []
    try {
      const confirmed = this.candidates
      await this.list(root,stop,mode)
      for (const key of input) {
        if (stop.aborted) break
        const candidate = confirmed.get(key)
        if (!candidate || !this.candidates.has(key)) continue
        this.deleting = candidate.source.id as SessionId
        try {
          if (await removeEmpty(this.ctx,candidate,stop)) {
            this.sources.delete(key)
            this.candidates.delete(key)
            removed.push(key)
          }
        } catch {
          // Keep locked or changed sessions and continue with independent rows.
          // 跳过锁定或已变化的条目，其他独立会话仍可清理。
        } finally { this.deleting = undefined }
      }
      return {removed}
    } finally { this.removing = undefined }
  }

  // A window leaving the page must not cancel another window's listing.
  // 多个窗口共用枚举，最后一个请求退出时才中止磁盘读取。
  private async subscribe(root: string, compression: Compression, signal?: AbortSignal) {
    if (signal?.aborted) return {issue:'cancelled'} as const
    if (!this.listing) {
      const controller = new AbortController()
      const promise = this.list(root,controller.signal,compression).finally(()=>{
        if (this.listing?.controller === controller) this.listing = undefined
      })
      this.listing = {controller,readers:0,promise}
    }
    const listing = this.listing
    listing.readers++
    const cancelled = {issue:'cancelled'} as const
    let leave: () => void
    const disconnected = new Promise<typeof cancelled>(resolve=>{
      leave = () => resolve(cancelled)
    })
    signal?.addEventListener('abort',leave!,{once:true})
    try {
      return await Promise.race([listing.promise,disconnected])
    } catch (error) {
      if (listing.controller.signal.aborted) return cancelled
      throw error
    } finally {
      signal?.removeEventListener('abort',leave!)
      if (--listing.readers===0 && this.listing === listing) {
        this.listing = undefined
        listing.controller.abort()
      }
    }
  }

  // Only the current request owns the disconnect hook. A late abort of a
  // previous response must not cancel a later poll or another window's job.
  // 只监听当前请求，旧响应迟到的中断不能误停后续轮询或其他窗口的任务。
  private bind(job: Job, signal?: AbortSignal) {
    job.detach?.()
    if (signal?.aborted) {
      this.stop(job.ticket)
      return false
    }
    const abort = () => this.stop(job.ticket)
    signal?.addEventListener('abort',abort,{once:true})
    job.detach = () => signal?.removeEventListener('abort',abort)
    return true
  }

  private start(input: unknown, signal?: AbortSignal) {
    if (signal?.aborted) return {issue:'cancelled'}
    if (this.closed || this.job) return {issue:'busy'}
    const keys = Array.isArray(input) ? input : [input]
    if (!keys.length || keys.length > batchLimit || new Set(keys).size !== keys.length ||
        !keys.every(key => typeof key === 'string' && /^[a-f0-9]{64}$/.test(key))) return {issue:'changed'}
    const ticket = randomUUID()
    const timeout = setTimeout(() => this.stop(ticket),idleTimeoutMs).unref()
    const job: Job = {keys,timeout,ticket,updates:[],done:false}
    this.job = job
    this.bind(job,signal)
    return {ticket}
  }

  // Wait for the first poll as acknowledgement of the ticket before doing I/O.
  // 首次轮询确认客户端已收到任务编号后，再创建工作线程读盘。
  private launch(job: Job) {
    // Resolve paths only after acknowledgement. Another window may have refreshed the inventory.
    // 等首次轮询确认后再从最新清单解析路径，避免读取其他窗口已确认过期的日志。
    const tasks: Task[] = job.keys.map(key=>({key,source:this.sources.get(key)}))
    const worker = new Worker(new URL('./optimization-worker.js',import.meta.url), {
      workerData:{tasks,format:{version:SESSION_FORMAT_VERSION,knownTypes:KNOWN_SESSION_EVENT_TYPES}},
      execArgv:[],resourceLimits:workerLimits,
    })
    job.worker = worker
    let completed = 0
    worker.on('message',(message: Update | Progress) => {
      if (this.job !== job || job.done) return
      if ('bytes' in message) job.progress = message
      else {
        job.updates.push(message)
        const next = tasks[++completed]
        job.progress = next && {key:next.key,index:completed+1,bytes:0,logical:0}
        job.done = !next
      }
      job.wake?.()
    })
    const finish = () => {
      if (this.job !== job || job.done) return
      for (const {key} of tasks.slice(completed)) job.updates.push({key,outcome:{issue:'failed'}})
      job.done = true
      job.wake?.()
    }
    worker.on('error',finish)
    worker.on('exit',finish)
  }

  private stop(ticket: string) {
    const job = this.job
    if (job?.ticket !== ticket) return
    this.job = undefined
    clearTimeout(job.timeout)
    job.detach?.()
    job.wake?.()
    void job.worker?.terminate()
  }

  private async poll(ticket: string, signal?: AbortSignal): Promise<Reply> {
    const job = this.job
    if (job?.ticket !== ticket) return {issue:'cancelled'}
    if (job.wake) return {issue:'busy'}
    if (!this.bind(job,signal)) return {issue:'cancelled'}
    if (!job.worker) {
      try { this.launch(job) }
      catch {
        this.stop(ticket)
        return {issue:'failed'}
      }
    }
    job.timeout.refresh()
    if (!job.done && !job.updates.length) {
      await new Promise<void>(resolve => {
        // Coalesce rapid completions without ever delaying the worker.
        // 合并短时间内完成的多条结果，不阻塞工作线程。
        let pending = false
        let timer = setTimeout(resolve,1000)
        job.wake = () => {
          if (job.done || this.job !== job) { clearTimeout(timer); resolve() }
          else if (!pending) {
            pending = true
            clearTimeout(timer)
            timer = setTimeout(resolve,32)
          }
        }
      })
      job.wake = undefined
    }
    if (this.job !== job) return {issue:'cancelled'}
    if (job.done) this.stop(ticket)
    // Recheck at delivery, including results queued before the latest refresh.
    // 发送前逐项核对，覆盖分析中和结果排队期间发生的清单更新。
    const updates = job.updates.splice(0)
    for (const update of updates) {
      if (!this.sources.has(update.key)) update.outcome = {issue:'changed'}
    }
    const progress = job.progress && this.sources.has(job.progress.key) ? job.progress : undefined
    return {done:job.done,updates,progress}
  }

  async request(action: unknown, key: unknown, signal?: AbortSignal) {
    if (this.closed || signal?.aborted) return {issue:'cancelled'}
    if (this.removing) return {issue:'busy'}
    if (action === 'removeEmpty') return this.remove(key,signal)
    if (action==='previewSlim' || action==='applySlim' || action==='restoreSlim' || action==='forgetSlim') {
      if (this.listing || this.job) return {issue:'busy'}
      const controller=this.removing=new AbortController()
      const stop=signal ? AbortSignal.any([controller.signal,signal]) : controller.signal
      try { return await this.editor.edit(action,key,this.sources,stop) }
      finally { this.removing=undefined }
    }
    if (action === 'list') {
      const backend = this.ctx.sessionPersistence
      const root = jsonlRoot(backend.persistenceId)
      const compression = root && jsonlCompression(backend)
      if (!root || !compression) return {issue:'unsupported'}
      return this.subscribe(root,compression,signal)
    }
    if (action === 'start') return this.start(key,signal)
    if (typeof key !== 'string') return {issue:'failed'}
    if (action === 'cancel') this.stop(key)
    if (action === 'poll') return this.poll(key,signal)
    return {issue:'cancelled'}
  }

  dispose() {
    this.closed = true
    this.removing?.abort()
    this.listing?.controller.abort()
    if (this.job) this.stop(this.job.ticket)
    this.sources.clear()
    this.candidates.clear()
  }
}
