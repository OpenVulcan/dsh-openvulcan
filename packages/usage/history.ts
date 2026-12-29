import { randomUUID } from 'node:crypto'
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

type Block = { revision: SessionPersistenceSnapshot['revision']; token: string; records: Sample[] }
export type History = {
  cursor: string; failed: number; records: Sample[]; parts: [string, number][]; removed?: string[]
}
export type HistoryReply = History | Pick<History, 'cursor' | 'failed'>
export type ScanProgress = { completed: number; total: number }

export function historyReader(storage: Pick<SessionPersistence, 'list' | 'open'>) {
  let cache = new Map<string, Block>()
  let cursor = randomUUID()
  let previous: { cursor: string; tokens: Set<string> } | undefined
  let reading: Promise<(since?: string) => History> | undefined
  let progress: ScanProgress | null = null
  async function scan() {
    const list = await storage.list()
    const next = new Map<string, Block>()
    let failed = 0
    for (const [completed, { header, revision }] of list.entries()) {
      progress = { completed, total: list.length }
      const old = cache.get(header.id)
      if (old && old.revision === revision) {
        next.set(header.id, old)
        continue
      }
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
        next.set(header.id, { revision, token: randomUUID(), records: fold.records })
      } catch { failed++ }
    }
    // Retain only the previous opaque membership, never a second copy of old logs.
    // 上一代只保留匿名标识。错过多次变更的页面重新获取完整快照。
    if (next.size !== cache.size || [...next].some(([id, block]) => block !== cache.get(id))) {
      previous = { cursor, tokens: new Set([...cache.values()].map(b => b.token)) }
      cursor = randomUUID()
      cache = next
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
