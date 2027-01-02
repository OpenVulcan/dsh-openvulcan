import { contextKind, tokens, toolTokens } from './estimates.ts'
import { botReference } from './bot-reference.ts'
import { recordedTier } from './service-tier.ts'
import { randomUUID } from 'node:crypto'
import { digest, HistoryChanged, UsageLedger, type Block, type Update } from './ledger.ts'
import { packPage, type Position, type Projection } from './wire.ts'
import type { SessionEvent } from '@deepseek-ai/dsh-session'
import type { SessionPersistence, SessionPersistenceSnapshot } from '@deepseek-ai/dsh-session-persistence'
import type { BotKind, Sample } from './prices.ts'
import type { LiveUsage } from './live.ts'

export const eventPageSize = 256

type Slot = { turn: number; step: number }
function same(slot: Slot | undefined, data: Slot) {
  return slot && slot.turn === data.turn && slot.step === data.step
}

// Preserve the DSH token meter's replacement slot across pages. Never retain message text or tool arguments.
// 跨页保留宿主计量器的替换位置，只保留统计字段。
export type BotActor = (id: string, input: unknown) => BotKind | { kind: BotKind; ref?: string } | undefined

export class UsageFold {
  private bot?: BotKind
  private botRef?: string
  private estimatedContext?: number
  private estimatedTools?: number
  constructor(private readonly id = '', private readonly preset?: string, private readonly actor?: BotActor) {}

  records: Sample[] = []
  private route = { provider: '', model: '' }
  private effort?: string
  private last?: Slot & { time: number }
  private start?: Slot & { time: number }
  replaceAt?: number

  // Keep the retry slot across writes, but release all committed samples.
  // 保留跨批次结算所需的位置，已写入的样本不再驻留。
  checkpoint() {
    this.records = []
    this.replaceAt = undefined
  }

  consume(event: SessionEvent | { type: 'llm/retry-started'; data: Slot; time: number }) {
    // Attribute only the dispatched turn. The owner may continue in the very same session.
    // 只标记派发的回合，同一会话后续的普通对话独立计量。
    if (event.type === 'turn/start') {
      this.bot = undefined
      this.estimatedContext = undefined
      this.botRef = this.id && this.preset === 'openvulcan-assistant' && Number.isSafeInteger(event.seq)
        ? botReference('ovbot:' + this.id + ':' + event.seq) : undefined
    }
    if (event.type === 'user/message' && this.preset === 'openvulcan-assistant') {
      const kind: string | undefined = event.data.source?.kind
      if (kind === 'schedule') this.bot = 'botAutomation'
      else if (kind === 'cobot-result' && !this.bot) this.bot = 'botService'
      else if (kind === 'user') this.bot = 'botMain'
    }
    if (event.type === 'user/message' && !this.bot && this.preset !== 'openvulcan-assistant') {
      const kind: string | undefined = event.data.source?.kind
      const resolve = () => {
        const actor = this.actor?.(this.id, event.data)
        if (typeof actor === 'string') return actor
        this.botRef = actor?.ref
        return actor?.kind
      }
      if (kind === 'cobot' || kind === 'openvulcan-task') { resolve(); this.bot = 'botTask' }
      else if (kind === 'cobot-crew-agent') {
        const source = event.data.source
        const saved = source && 'botKind' in source ? source.botKind : undefined
        const ref = source && 'botRef' in source ? source.botRef : undefined
        if (typeof ref === 'string' && /^[a-f0-9]{24}$/.test(ref)) this.botRef = ref
        this.bot = saved === 'botGroup' || saved === 'botTask' || saved === 'botAgent'
          ? saved : resolve() ?? 'botAgent'
      } else if (kind === 'goal' || kind === 'user') this.bot = resolve()
    }
    if (event.type === 'user/message') {
      const kind: string | undefined = event.data.source?.kind
      if (kind === contextKind) this.estimatedContext = event.data.content.reduce((n, block) =>
        n + (block.type === 'text' ? tokens(block.text) : 0), 0)
      else if (kind === 'cobot-withdrawn') this.estimatedContext = undefined
    }
    if (event.type === 'request/header') {
      this.estimatedTools = toolTokens(event.data.header.tools) || undefined
      const { provider, model, reasoningEffort } = event.data.header.config
      this.route = { provider, model }
      this.effort = reasoningEffort
      return
    }
    if (event.type === 'request/context') {
      const { provider, model } = event.data
      if (provider !== this.route.provider || model !== this.route.model) this.effort = undefined
      this.route = { provider, model }
      return
    }
    if (event.type === 'step/start' || event.type === 'llm/retry-started') {
      if (event.type === 'llm/retry-started' && same(this.last, event.data)) this.last = undefined
      this.start = { turn: event.data.turn, step: event.data.step, time: event.time }
      return
    }
    if (event.type !== 'assistant/message' && event.type !== 'assistant/attempt') return
    const { turn, step, stream } = event.data
    let usage = event.type === 'assistant/message' ? event.data.usage : undefined
    let serviceTier = recordedTier(usage)
    let finish: number | undefined
    let first: number | undefined
    for (const record of stream) {
      if (record.type === 'chunk') {
        if (record.chunk.type === 'usage') {
          serviceTier = recordedTier(record.chunk.usage) ?? serviceTier
          if (!(event.type === 'assistant/message' && event.data.usage)) usage = record.chunk.usage
        }
        if (record.chunk.type === 'finish') finish = record.time
      } else first ??= record.time0
    }
    if (!usage) return
    const { inputTokens: input, outputTokens: output, cacheReadTokens: read = 0, cacheWriteTokens: write = 0 } = usage
    const total = usage.totalTokens ?? input + read + write + output
    if (![input, output, read, write, total].every(n => Number.isSafeInteger(n) && n >= 0)) return
    const source = event.type === 'assistant/message' ? event.data.message.source : undefined
    const { provider, model } = source?.provider && source.model ? source : this.route
    const time = same(this.start, event.data) ? this.start!.time : event.time
    const latency = first != null && first >= time && same(this.start, event.data) ? first - time : undefined
    const speed = first != null && finish != null && finish > first && output ? output * 1000 / (finish - first) : undefined
    const effort = provider === this.route.provider && model === this.route.model ? this.effort : undefined
    const attempt = event.type === 'assistant/attempt'
    if (same(this.last, event.data)) {
      if (this.records.length) this.records.pop()
      else this.replaceAt = this.last!.time
    }
    const botKind = this.bot ?? (this.preset === 'openvulcan-assistant' ? 'botMain' : undefined)
    this.records.push({
      ...(this.estimatedContext && { estimatedContext:this.estimatedContext }),
      ...((botKind || this.estimatedContext) && this.estimatedTools && { estimatedTools:this.estimatedTools }),
      ...(botKind && { source: 'collaboration', botKind, ...(this.botRef && { botRef: this.botRef }) }), provider, model, time, input, output, read, write, total, attempt, effort, latency, speed, ...(serviceTier && { serviceTier }) })
    this.last = attempt && finish != null ? undefined : { turn, step, time }
    if (attempt && finish != null) this.start = undefined
  }
}


export type History = {
  cursor: string; failed: number; records: Sample[]; parts: [string, number][]; removed?: string[]
}
export type HistoryReply = History | Pick<History, 'cursor' | 'failed'>
export type ScanProgress = { completed: number; total: number }

type Storage = Pick<SessionPersistence, 'list' | 'open' | 'persistenceId'> & Partial<Pick<SessionPersistence, 'stat'>>

const instances = new WeakMap<Storage, string>()
// Revisions are comparable across processes only for a named persistence store.
// 只有带稳定标识的存储，其日志版本才可以跨进程复用。
export function usageSync(storage: Storage, ledger: UsageLedger, live?: LiveUsage, actor?: BotActor, signal?: AbortSignal) {
  const instance = storage.persistenceId ?? instances.get(storage) ?? randomUUID()
  instances.set(storage, instance)
  return async (list: readonly SessionPersistenceSnapshot[], progress?: (n: number) => void, fresh?: Map<string, Block>) => {
    signal?.throwIfAborted()
    const lookup = ledger.lookup()
    const updates: Update[] = []
    let failed = 0
    for (const [completed, item] of list.entries()) {
      signal?.throwIfAborted()
      const { header, revision } = item
      progress?.(completed)
      const key = digest(header.id)
      // Reclassify retained logs once. Keys stay stable so historical totals do not double.
      // 按原键替换仍在的会话，已删除会话保留原统计。
      const stamp = digest(JSON.stringify(['bot-turns-v1', instance, revision]))
      const old = lookup(key)
      if (old?.revision === stamp) continue
      try {
        if (live && await live.persist(item, key, stamp, old, signal)) continue
        signal?.throwIfAborted()
        const handle = await storage.open(header.id, 'read')
        const fold = new UsageFold(header.id, header.agentPreset, actor)
        try {
          let offset: number = handle.inheritedEventCount
          for (;;) {
            signal?.throwIfAborted()
            const { events } = await handle.read(offset, eventPageSize)
            signal?.throwIfAborted()
            for (const event of events) fold.consume(event)
            if (!events.length) break
            offset += events.length
          }
        } finally { await handle.close() }
        if (storage.stat && (await storage.stat(header.id))?.revision !== revision) { failed++; continue }
        updates.push({ key, revision: stamp, previous: old?.token, records: fold.records })
      } catch { failed++ }
    }
    signal?.throwIfAborted()
    ledger.replace(updates, fresh)
    return failed
  }
}

export function historyReader(storage: Storage, ledger = new UsageLedger(), sync = usageSync(storage, ledger)) {
  let cache = new Map<string, Block>()
  let cursor = ''
  let previous: { cursor: string; tokens: Set<string> } | undefined
  let reading: Promise<(since?: string) => Projection> | undefined
  const views = new Map<string, Projection>()
  const legacy = new WeakMap<Projection, History>()
  let progress: ScanProgress | null = null
  async function scan() {
    const list = await storage.list()
    const fresh = new Map<string, Block>()
    const failed = await sync(list, completed => { progress = { completed, total: list.length } }, fresh)
    const next = ledger.snapshot(cache, cursor, fresh)
    if (next.cursor !== cursor) {
      previous = cursor ? { cursor, tokens: new Set([...cache.values()].map(b => b.token)) } : undefined
      cursor = next.cursor
      cache = next.blocks
      views.clear()
    }
    // Keep only references for this cursor (full and one incremental view).
    // 翻页复用当前快照的块引用，最多保留全量与上次游标的增量两份视图。
    return (since?: string) => {
      const base = since === cursor ? cursor : since === previous?.cursor ? since : undefined
      const known = views.get(base ?? '')
      if (known && known.failed === failed) return known
      const result: Projection = { cursor, failed, blocks: [] }
      if (base !== cursor) {
        const removed = base ? new Set(previous!.tokens) : undefined
        for (const block of cache.values()) {
          if (removed?.delete(block.token)) continue
          result.blocks.push(block)
        }
        if (removed) result.removed = [...removed]
      }
      views.set(base ?? '', result)
      return result
    }
  }
  async function project(since?: string) {
    const reply = await (reading ??= scan().finally(() => { reading = undefined; progress = null }))
    return reply(since)
  }
  async function read(since?: string): Promise<History> {
    const view = await project(since)
    const cached = legacy.get(view)
    if (cached) return cached
    const { cursor, failed, blocks, removed } = view
    const history: History = { cursor, failed, ...(removed && { removed }),
      parts: blocks.map(block => [block.token, block.records.length]),
      records: blocks.flatMap(block => block.records) }
    legacy.set(view, history)
    return history
  }
  read.project = project
  read.page = async (since?: string) => {
    const view = await project(since)
    return view.cursor === since ? { cursor: view.cursor, failed: view.failed } : packPage(view)
  }
  read.more = (since: string | undefined, expected: string, next: Position) => {
    const view = views.get(since === previous?.cursor ? since ?? '' : '')
    if (!view || expected !== cursor || !ledger.isCurrent(cursor)) throw new HistoryChanged()
    if (!Array.isArray(next) || next.length !== 2 || !next.every(n => Number.isSafeInteger(n) && n >= 0) ||
        next[0] >= view.blocks.length || next[1] >= Math.max(1, view.blocks[next[0]]!.records.length)) throw new HistoryChanged()
    return packPage(view, next)
  }
  // All readers share this scan. Observing it never opens another session.
  // 读取进度只观察当前共享扫描，不会再次打开会话。
  read.progress = () => progress
  return read
}
