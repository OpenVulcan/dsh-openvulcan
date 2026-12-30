import { randomUUID } from 'node:crypto'
import { digest, UsageLedger, type Block, type Update } from './ledger.ts'
import type { SessionEvent } from '@deepseek-ai/dsh-session'
import type { SessionPersistence, SessionPersistenceSnapshot } from '@deepseek-ai/dsh-session-persistence'
import type { Sample } from './prices.ts'

type Slot = { turn: number; step: number }
function same(slot: Slot | undefined, data: Slot) {
  return slot && slot.turn === data.turn && slot.step === data.step
}

// Preserve the DSH token meter's replacement slot across pages. Never retain message text or tool arguments.
// 跨页保留宿主计量器的替换位置，只保留统计字段。
export class UsageFold {
  records: Sample[] = []
  private route = { provider: '', model: '' }
  private effort?: string
  private last?: Slot
  private start?: Slot & { time: number }

  consume(event: SessionEvent | { type: 'llm/retry-started'; data: Slot; time: number }) {
    if (event.type === 'request/header') {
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
    let finish: number | undefined
    let first: number | undefined
    for (const record of stream) {
      if (record.type === 'chunk') {
        if (record.chunk.type === 'usage' && !(event.type === 'assistant/message' && event.data.usage)) usage = record.chunk.usage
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
    if (same(this.last, event.data)) this.records.pop()
    this.records.push({ provider, model, time, input, output, read, write, total, attempt, effort, latency, speed })
    this.last = attempt && finish != null ? undefined : { turn, step }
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
export function usageSync(storage: Storage, ledger: UsageLedger) {
  const instance = storage.persistenceId ?? instances.get(storage) ?? randomUUID()
  instances.set(storage, instance)
  return async (list: readonly SessionPersistenceSnapshot[], progress?: (n: number) => void) => {
    const lookup = ledger.lookup()
    const updates: Update[] = []
    let failed = 0
    for (const [completed, { header, revision }] of list.entries()) {
      progress?.(completed)
      const key = digest(header.id)
      const stamp = digest(JSON.stringify([instance, revision]))
      const old = lookup(key)
      if (old?.revision === stamp) continue
      try {
        const handle = await storage.open(header.id, 'read')
        const fold = new UsageFold()
        try {
          let offset: number = handle.inheritedEventCount
          for (;;) {
            const { events } = await handle.read(offset, 256)
            for (const event of events) fold.consume(event)
            if (events.length < 256) break
            offset += events.length
          }
        } finally { await handle.close() }
        if (storage.stat && (await storage.stat(header.id))?.revision !== revision) { failed++; continue }
        updates.push({ key, revision: stamp, previous: old?.token, records: fold.records })
      } catch { failed++ }
    }
    ledger.replace(updates)
    return failed
  }
}

export function historyReader(storage: Storage, ledger = new UsageLedger()) {
  const sync = usageSync(storage, ledger)
  let cache = new Map<string, Block>()
  let cursor = ''
  let previous: { cursor: string; tokens: Set<string> } | undefined
  let reading: Promise<(since?: string) => History> | undefined
  let progress: ScanProgress | null = null
  async function scan() {
    const list = await storage.list()
    const failed = await sync(list, completed => { progress = { completed, total: list.length } })
    const next = ledger.snapshot(cache, cursor)
    if (next.cursor !== cursor) {
      previous = cursor ? { cursor, tokens: new Set([...cache.values()].map(b => b.token)) } : undefined
      cursor = next.cursor
      cache = next.blocks
    }
    const replies = new Map<string, History>()
    return (since?: string) => {
      const base = since === cursor ? cursor : since === previous?.cursor ? since : undefined
      const known = replies.get(base ?? '')
      if (known) return known
      const result: History = { cursor, failed, records: [], parts: [] }
      if (base !== cursor) {
        const removed = base ? new Set(previous!.tokens) : undefined
        for (const block of cache.values()) {
          if (removed?.delete(block.token)) continue
          result.parts.push([block.token, block.records.length])
          for (const record of block.records) result.records.push(record)
        }
        if (removed) result.removed = [...removed]
      }
      replies.set(base ?? '', result)
      return result
    }
  }
  async function read(since?: string) {
    const reply = await (reading ??= scan().finally(() => { reading = undefined; progress = null }))
    return reply(since)
  }
  // All readers share this scan. Observing it never opens another session.
  // 读取进度只观察当前共享扫描，不会再次打开会话。
  read.progress = () => progress
  return read
}
