export const detectionPath = '/api/openvulcan/model-detection'
export const detectionId = 'openvulcan-detection'
export const sources = ['auto', 'official', 'mirror'] as const
export const timeouts = [60, 120, 300] as const
export interface Preferences {
  count: 1 | 3
  parallel?: boolean
  source: typeof sources[number]
  timeout: typeof timeouts[number]
}
export const defaults: Preferences = { count: 3, parallel: true, source: 'auto', timeout: 120 }
export function validPreferences(p: Preferences): boolean {
  return !!p && (p.count === 1 || p.count === 3) && (p.parallel === undefined || typeof p.parallel === 'boolean') &&
    sources.includes(p.source) && timeouts.includes(p.timeout)
}
export interface Target { provider: string; model: string; effort?: string }
export interface Prediction {
  decision: 'scored' | 'partial' | 'unscorable' | 'not_model'
  used: number
  replay: boolean
  confidence: number | null
  candidates: { id: string; name: string; score: number; probability: number | null }[]
}
export type Failure = 'unavailable' | 'failed' | 'timedOut' | 'dataFailed' | 'busy' | 'cancelled'
export type BankStage = 'loading' | 'bankManifest' | 'bankDownload'
export interface SampleUsage {
  inputTokens: number
  outputTokens: number
  cacheReadTokens?: number
  cacheWriteTokens?: number
  totalTokens?: number
}
export interface Sample {
  serviceTier?: import('../usage/prices.ts').ServiceTier
  state: 'pending' | 'waiting' | 'streaming' | 'done' | 'skipped' | 'cancelled' | 'failed' | 'timedOut' | 'unavailable'
  expected: number
  received: number
  offsetMs?: number
  firstMs?: number
  elapsedMs?: number
  estimated?: number
  usage?: SampleUsage
}
export interface Progress {
  preparing?: 'verifyModel' | BankStage
  samples?: Sample[]
  elapsedMs?: number
  completed: number
  phase: 'loading' | 'sampling' | 'scoring' | 'done'
  builtAt?: string
  result?: Prediction
  error?: Failure
}
export interface Challenge { prompt: string; expected_count: number }
export interface Answer { text: string; expected_count: number }
