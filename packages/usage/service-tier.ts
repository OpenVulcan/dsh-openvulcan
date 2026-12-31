import { AsyncLocalStorage } from 'node:async_hooks'
import type { StreamChunk } from '@deepseek-ai/dsh-llm'
import type { PiAiAdapter } from '@deepseek-ai/dsh-llm-pi-ai'
import type { ServiceTier } from './prices.ts'

type Meter = { requested?: ServiceTier; reported?: ServiceTier }
const active = new AsyncLocalStorage<Meter>()
const object = (v: unknown): v is Record<string,unknown> => typeof v === 'object' && v !== null
function tier(value: unknown): ServiceTier | undefined {
  if (value === 'priority' || value === 'fast' || value === 'ultrafast') return value
  if (value === 'default' || value === 'standard') return 'standard'
  if (typeof value === 'string') return 'unknown'
}

export function recordedTier(usage: unknown) {
  if (object(usage)) return tier(usage.openvulcanServiceTier)
}

// Capture the outgoing payload after account validation, never the mutable preference.
// 只记录账号校验后实际发出的档位，历史记录不查询当前偏好。
export function dispatched<T>(payload: T): T {
  const meter = active.getStore()
  if (meter && object(payload)) {
    meter.requested = tier(payload.service_tier) ?? 'standard'
    meter.reported = undefined
  }
  return payload
}

export function observeTier(event: unknown) {
  const meter = active.getStore()
  if (!meter || !object(event)) return
  const response = object(event.response) ? event.response : event
  if (event.type === 'response.created') meter.reported = undefined
  const actual = tier(response.service_tier)
  if (actual) meter.reported = actual
}

// pi-ai maps away provider fields. Carry just the enum across that boundary, scoped
// to this iterator (including retries), even for overlapping calls to the same route.
// pi-ai 会剥除原始供应商字段。按流隔离，只将档位枚举带入用量事件。
export async function* metered(stream: AsyncIterable<StreamChunk>): AsyncGenerator<StreamChunk> {
  const meter: Meter = {}
  const iterator = stream[Symbol.asyncIterator]()
  let done = false
  try {
    while (true) {
      const next = await active.run(meter, () => iterator.next())
      if (next.done) { done = true; return }
      const chunk = next.value
      const value = meter.reported ?? meter.requested
      if (chunk.type === 'usage' && value) {
        const usage = { ...chunk.usage, openvulcanServiceTier: value }
        yield { ...chunk, usage }
      } else yield chunk
    }
  } finally {
    if (!done) await active.run(meter, () => iterator.return?.())
  }
}

export function meterAdapter(adapter: Pick<PiAiAdapter,'stream'|'prepareCall'>, route: string) {
  const { stream, prepareCall } = adapter
  const direct: typeof stream = options => {
    const events = stream.call(adapter,options)
    return options.provider === route ? metered(events) : events
  }
  const prepare: typeof prepareCall = async (...args) => {
    const call = await prepareCall.apply(adapter,args)
    return args[0] !== route ? call : { ...call, stream: options => metered(call.stream(options)) }
  }
  adapter.stream = direct
  adapter.prepareCall = prepare
  return () => {
    if (adapter.stream === direct) adapter.stream = stream
    if (adapter.prepareCall === prepare) adapter.prepareCall = prepareCall
  }
}
