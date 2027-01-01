import type { Host, HostEvent, Session } from './host.ts'
import type { State } from './state.ts'
import type { CompressionSample } from '../../../core/thresholds.ts'

// Pair the native meter readings around a committed compaction. The summarizer
// can use a different model, so use the session's routed request for attribution.
export function nativeFeedback(state: State, measure: (session: Session) => number | undefined) {
  const key = 'cobotCompression'
  type Sample = CompressionSample & { session: string }
  let pending: { session: Session; id: string; before: number; summary: boolean } | undefined
  return {
    event(session: Session, event: HostEvent) {
      const { compactionId, error } = event.data as { compactionId?: string; error?: unknown }
      if (!compactionId) return
      if (event.type === 'compaction/start') {
        const before = measure(session)
        pending = before && before > 0 ? { session, id: compactionId, before, summary: false } : undefined
        return
      }
      if (pending?.session !== session || pending.id !== compactionId) return
      if (event.type === 'compaction/summary') pending.summary = true
      if (event.type !== 'compaction/end') return
      const { before, summary } = pending
      pending = undefined
      if (error !== undefined || !summary) return
      const route = session.requestContext?.()
      const after = measure(session)
      if (route?.contextWindow && after !== undefined && Number.isFinite(after) && after >= 0)
        state.set(key, { session: session.id, provider: route.provider, model: route.model,
          window: route.contextWindow, before, after } satisfies Sample)
    },
    read(session: string, provider: string, model: string) {
      const saved = state.get<Sample | undefined>(key, undefined)
      return saved?.session === session && saved.provider === provider && saved.model === model ? saved : undefined
    },
  }
}

// This experiment is calibrated for a specific window and output reservation.
// DeepSeek's catalog can replace either under an otherwise identical model id.
const windowTokens = 1_048_576
const outputTokens = 256_000
const policies = {
  conservative: { thresholdRatio: 256_000 / windowTokens, retainTokens: 48_000 },
  balanced: { thresholdRatio: 128_000 / windowTokens, retainTokens: 32_000 },
  early: { thresholdRatio: 5 / 64, retainRatio: 0.03 },
}

// Only used inside CoBot's isolated compaction-basic preset. The default path
// performs no discovery or model call and passes no policy to DSH.
export async function compressionPolicies(ctx: Host, compression?: unknown) {
  if (compression !== 'conservative' && compression !== 'balanced' && compression !== 'early') return {}
  const llm = ctx.get('llm')
  if (typeof llm?.resolveModelInfo !== 'function') return {}
  const signal = AbortSignal.timeout(2000)
  const routes = ['deepseek-account', 'deepseek-official'].flatMap(provider =>
    ['deepseek-flash', 'deepseek-v4-pro'].map(async model => {
      try {
        const info = await llm.resolveModelInfo(provider, model, signal)
        if (signal.aborted || info?.provider !== provider || info.id !== model ||
          info.context?.contextWindow !== windowTokens || info.defaultMaxTokens !== outputTokens) return
        return { provider, model, ...policies[compression] }
      } catch {
        // An unavailable adapter must not prevent the main session from opening.
        return
      }
    })
  )
  const modelPolicies = (await Promise.all(routes)).filter(entry => entry !== undefined)
  return modelPolicies.length ? { config: { modelPolicies } } : {}
}
