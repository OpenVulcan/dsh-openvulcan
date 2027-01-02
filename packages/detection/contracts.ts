export const detectionPath = '/api/openvulcan/model-detection'
export const detectionId = 'openvulcan-detection'
export const sources = ['auto', 'official', 'mirror'] as const
export const timeouts = [60, 120, 300] as const
export const modes = ['text', 'image', 'compare'] as const
export type Mode = typeof modes[number]
export interface Preferences {
  mode?: Mode
  count: 1 | 3
  parallel?: boolean
  source: typeof sources[number]
  timeout: typeof timeouts[number]
}
export const defaults: Preferences = { mode: 'text', count: 3, parallel: true, source: 'auto', timeout: 120 }
export const needsImage = (mode?: Mode) => mode === 'image' || mode === 'compare'
export const requestsPerModel = (p: Preferences) => p.count * (p.mode === 'compare' ? 2 : 1)
export function validPreferences(p: Preferences): boolean {
  return !!p && (p.count === 1 || p.count === 3) && (p.parallel === undefined || typeof p.parallel === 'boolean') &&
    (p.mode === undefined || modes.includes(p.mode)) && (p.mode !== 'compare' || p.count === 3) &&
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
export type Failure = 'unavailable' | 'failed' | 'timedOut' | 'dataFailed' | 'busy' | 'cancelled' | 'noVision' | 'renderFailed'
export type BankStage = 'loading' | 'bankManifest' | 'bankDownload' | 'rendering'
export interface SampleUsage {
  inputTokens: number
  outputTokens: number
  cacheReadTokens?: number
  cacheWriteTokens?: number
  totalTokens?: number
}
export interface Sample {
  costUSD?: number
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
export interface Round {
  samples?: Sample[]
  offsetMs?: number
  elapsedMs?: number
  completed: number
  phase: 'pending' | 'loading' | 'sampling' | 'scoring' | 'done' | 'skipped'
  result?: Prediction
  error?: Failure
}
export interface Progress extends Round {
  preparing?: 'verifyModel' | BankStage
  builtAt?: string
  comparison?: { text: Round; image: Round }
}
export const samplesOf = (p: Progress) => p.comparison
  ? [...p.comparison.text.samples ?? [], ...p.comparison.image.samples ?? []] : p.samples ?? []
export interface Challenge { prompt: string; expected_count: number; image?: { png: string; text: string } }
export interface Answer { text: string; expected_count: number }
