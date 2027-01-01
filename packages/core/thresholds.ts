import { originalAccountId, type AccountDirectory } from '../accounts/contracts.ts'

// Match Vulcan Code's compaction nodes, independently of the ChatGPT window presets.
// 与 Vulcan Code 的压缩档位对齐，独立于 ChatGPT 模型窗口预设。
const standardNodes = [200_000, 256_000, 272_000, 373_000, 500_000]
export const million = 1_000_000
export const initialNodes = [...standardNodes, million]

// DSH compaction-basic's default pressure rule. Keep the fractional value
// until the provider's extra margin has been applied.
export function hostPressure(window: number) {
  return Math.min(window * .9, window - 32_768)
}

export type CompressionSample = {
  provider: string; model: string; window: number; before: number; after: number
}

// Always start from the model baseline, never the last adjusted value. Reserve up
// to 10% more for a large surviving tail, but leave 5% for new work when possible.
export function afterCompression(base: number, window: number, sample?: CompressionSample) {
  if (!sample || sample.window !== window || !Number.isFinite(sample.before) || !Number.isFinite(sample.after)
    || sample.before <= 0 || sample.after < 0 || base <= 0) return base
  const retained = Math.min(1, sample.after / sample.before)
  const earlier = Math.floor(base - window * .1 * retained)
  return Math.min(base, Math.max(earlier, sample.after + Math.ceil(window * .05)))
}

export function inlinePressure(window: number, limit = 0, priorInput = 0, summary = false) {
  const minimum = 1024
  if (summary) return minimum
  const pressure = hostPressure(window)
  const target = Math.floor(pressure - window * .1)
  const initial = limit > 0 ? Math.min(limit, target) : target
  // A large user message can survive compaction verbatim. Leave room to grow.
  const next = priorInput > 0 ? Math.min(pressure - window * .02, priorInput + window * .05) : 0
  return Math.max(minimum, initial, Math.floor(next))
}
export interface SessionNode { route: string; tokens: number }
export interface Thresholds {
  thresholdNodes?: readonly number[]
  thresholdDefaults?: Readonly<Record<string, number>>
  thresholdSessions?: Readonly<Record<string, SessionNode>>
}

export function serviceFor(provider: string, info?: AccountDirectory | null) {
  return info?.accounts.find(a => a.id === provider)?.provider ?? originalAccountId(provider, info)
}

export function fits(value: number, window?: number) {
  return Number.isSafeInteger(value) && value > 0 && !!window && value <= window
}

export function defaultThreshold(config: Thresholds, route: string, window?: number) {
  const value = config.thresholdDefaults?.[route] ?? 0
  return fits(value, window) ? value : 0
}

// A zero override explicitly keeps automatic mode when the model has a preset.
// 模型有默认节点时，零值表示会话明确选择了自动。
export function currentThreshold(config: Thresholds, session: string, route: string, window?: number) {
  const saved = config.thresholdSessions?.[session]
  return saved?.route === route && (saved.tokens === 0 || fits(saved.tokens, window))
    ? saved.tokens : defaultThreshold(config, route, window)
}

export function nodesFor(config: Thresholds, window?: number, ...selected: number[]) {
  return [...new Set([...(config.thresholdNodes ?? initialNodes), ...selected])]
    .filter(n => fits(n, window)).sort((a, b) => a - b)
}

export function quickNodes(config: Thresholds, window: number, base: number) {
  return nodesFor(config, window, base)
}

export function parseNode(raw: string) {
  const match = /^(\d+)\s*([km]?)$/i.exec(raw.trim())
  if (!match) return
  const count = Number(match[1]) * (/^m$/i.test(match[2]!) ? million : match[2] ? 1000 : 1)
  if (Number.isSafeInteger(count) && count > 0) return count
}

export function formatNode(value: number, automatic: string) {
  return !value ? automatic : value % million === 0 ? value / million + 'M' : value % 1000 === 0 ? value / 1000 + 'K' : value.toLocaleString()
}
