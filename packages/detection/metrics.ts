import type { Sample, SampleUsage } from './contracts.ts'

const count = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0

// Whitelist usage fields. DSH inputTokens excludes both cache buckets.
// 只投影用量字段。DSH 的输入量不含读缓存和写缓存。
export function reportedUsage(usage: SampleUsage): SampleUsage | undefined {
  const { inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens, totalTokens } = usage
  if (![inputTokens, outputTokens].every(count)) return
  const result: SampleUsage = { inputTokens, outputTokens }
  if (count(cacheReadTokens)) result.cacheReadTokens = cacheReadTokens
  if (count(cacheWriteTokens)) result.cacheWriteTokens = cacheWriteTokens
  result.totalTokens = count(totalTokens) ? totalTokens
    : inputTokens + outputTokens + (result.cacheReadTokens ?? 0) + (result.cacheWriteTokens ?? 0)
  return result
}

export function usageSummary(samples: Sample[]) {
  const reported = samples.flatMap(s => s.usage ? [s.usage] : [])
  function sum(key: keyof SampleUsage) {
    if (!reported.length || reported.some(row => row[key] == null)) return
    return reported.reduce((total, row) => total + row[key]!, 0)
  }
  return {
    reports: reported.length,
    requests: samples.filter(s => s.offsetMs != null).length,
    total: sum('totalTokens'), input: sum('inputTokens'), output: sum('outputTokens'),
    read: sum('cacheReadTokens'), write: sum('cacheWriteTokens'),
  }
}

export function sampleMetrics(sample: Sample, elapsedMs: number) {
  const elapsed = sample.elapsedMs ?? (sample.offsetMs == null ? undefined : Math.max(0, elapsedMs - sample.offsetMs))
  const tokens = sample.usage?.outputTokens ?? sample.estimated
  const duration = sample.firstMs != null && elapsed != null ? elapsed - sample.firstMs : 0
  return { elapsed, tokens, estimated: !sample.usage,
    speed: tokens && duration >= 1 ? tokens * 1000 / duration : undefined }
}
