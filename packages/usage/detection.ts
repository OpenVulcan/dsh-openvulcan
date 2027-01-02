import type { DetectionRecorder } from '../detection/host.ts'
import { sampleMetrics } from '../detection/metrics.ts'
import { digest, type UsageLedger } from './ledger.ts'
import type { Sample } from './prices.ts'

declare module '@deepseek-ai/cordis' {
  interface Context { openvulcanDetectionUsage: DetectionRecorder }
}

export function detectionRecorder(ledger: UsageLedger, onFailure: () => void): DetectionRecorder {
  return (id, time, { provider, model, effort }, sample, quote) => {
    const usage = sample.usage
    if (!usage || usage.totalTokens == null) return
    const { inputTokens: input, outputTokens: output, cacheReadTokens: read = 0, cacheWriteTokens: write = 0, totalTokens: total } = usage
    if (![input, output, read, write, total].every(n => Number.isSafeInteger(n) && n >= 0)) return
    const row: Sample = { source: 'detection', provider, model, effort, ...(sample.serviceTier && { serviceTier:sample.serviceTier }), time, input, output, read, write, total,
      attempt: sample.state !== 'done', latency: sample.firstMs, speed: sampleMetrics(sample, 0).speed }
    // Session keys are bare digests. A separate namespace keeps each immutable sample
    // independent of session rescans and avoids storing the polling handle.
    // 会话键是纯摘要。采样独立存放，不受会话重扫影响，也不保留轮询凭证。
    try {
      ledger.replace([{ key: 'detection:' + digest(id), revision: '1', records: [row] }])
      sample.costUSD = quote?.(row)
    } catch { onFailure() }
  }
}
