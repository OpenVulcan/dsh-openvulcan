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

type History = { records: Sample[]; failed: number }
export function historyReader(storage: Pick<SessionPersistence, 'list' | 'open'>) {
  const cache = new Map<string, { revision: SessionPersistenceSnapshot['revision']; records: Sample[] }>()
  let reading: Promise<History> | undefined
  async function scan() {
    const list = await storage.list()
    const live = new Set<string>(list.map(s => s.header.id))
    for (const id of cache.keys()) if (!live.has(id)) cache.delete(id)
    const result: History = { records: [], failed: 0 }
    for (const { header, revision } of list) {
      const old = cache.get(header.id)
      if (old && old.revision === revision) {
        for (const record of old.records) result.records.push(record)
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
        cache.set(header.id, { revision, records: fold.records })
        for (const record of fold.records) result.records.push(record)
      } catch { result.failed++ }
    }
    return result
  }
  return () => reading ??= scan().finally(() => { reading = undefined })
}
