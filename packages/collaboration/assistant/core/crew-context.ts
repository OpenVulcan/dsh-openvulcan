import { contextStrategy } from '../../continuity.ts'
import { currentThreshold, type CompressionSample } from '../../../core/thresholds.ts'
import { tokens, toolTokens } from '../../../usage/estimates.ts'
import { contextSummaryPrompt } from './bot-prompts.ts'
import { chatWindow, fixedInputBytes, speakerSession } from './context-window.ts'
import type { CrewMessage, CrewStore } from './cobot-crew-store.ts'
import { check } from './cobot-ledger.ts'
import type { Host } from './host.ts'
import { toolDeclarations, type Request, type Model, type ModelRoute } from './model.ts'
import { bounded, redact } from './redact.ts'

type Summary = { through: number; text: string; sources: string[]; incomplete?: boolean; feedback?: CompressionSample }
type Meter = { breakdown?: { systemTokens: number; toolsTokens: number; messageTokens: number }; used: number; window: number; retained: number; estimated: boolean; recovered?: boolean; partial?: boolean }
type Saved = { summary?: Summary; meter?: Meter; provider?: string; model?: string }
const key = (room: string, bot: string) => 'crewContext:' + room + ':' + bot
function feedback(summary: Summary | undefined, route: ModelRoute) {
  const sample = summary?.feedback
  return sample?.provider === route.provider && sample.model === route.model ? sample : undefined
}

export function speakerMeter(store: CrewStore, room: string, bot: string, model: ModelRoute) {
  const saved = store.state.get<Saved>(key(room, bot), {})
  const same = saved.provider === model.provider && saved.model === model.model
  return { session: speakerSession(room, bot), bot, model,
    ...(same && saved.meter), summarized: !!saved.summary, feedback: feedback(saved.summary, model) }
}

async function resolveWindow(ctx: Host, req: Request) {
  const { provider, model } = req.route
  try {
    const info = await ctx.get('llm')?.resolveModelInfo?.(provider, model,
      AbortSignal.any([req.signal, AbortSignal.timeout(3000)]))
    const value = info?.context?.contextWindow
    if (Number.isSafeInteger(value) && value > 0) return value as number
  } catch { req.signal.throwIfAborted() }
}

type History = {
  store: CrewStore; ctx: Host; room: string; bot: string; before?: number
  allowed: (sources: string[]) => boolean
  track: (sources: string[]) => void
  render: (messages: CrewMessage[]) => string[][]
  compressing: (active: boolean) => void
}

// Only historical dialogue can be compacted. Never trim the request, active grants,
// attachments or the current tool transcript to make a chart look less full.
export async function withHistory(req: Request, source: History, send: Model) {
  const { store, room, bot, ctx, allowed, track, render } = source
  const { state } = store
  const storage = key(room, bot)
  const revision = () => state.get('crewRevision:' + room, '')
  const start = revision()
  const verify = () => { req.check(); check(start === revision(), 'conflict') }
  const base = req.input as Record<string, unknown>
  const fixed = JSON.stringify(base)
  const known = await resolveWindow(ctx, req)
  verify()
  if (!known && Buffer.byteLength(fixed) > fixedInputBytes) throw Error('model_input_limit')
  const { provider, model } = req.route
  const window = known ?? Math.floor(fixedInputBytes / 4)
  const control = ctx.get('openvulcanControl')
  const service = ctx.get('openvulcanTaskService')?.(provider) ?? provider
  const selected = currentThreshold({
    thresholdDefaults: control?.thresholdDefaults?.get(), thresholdSessions: control?.thresholdSessions?.get(),
  }, speakerSession(room, bot), service + '/' + model, known)
  const cached = state.get<Saved>(storage, {}).summary
  let summary = cached && cached.through < (source.before ?? Infinity) && allowed(cached.sources) ? cached : undefined
  const { threshold, output, safe } = chatWindow(window, selected, known ? feedback(summary, req.route) : undefined)
  const systemTokens = tokens(req.system), toolsTokens = toolTokens(toolDeclarations(req.tools ?? {}))
  const envelope = 64
  const overhead = systemTokens + toolsTokens + envelope
  const fixedCost = overhead + tokens(fixed)
  if (known && fixedCost >= safe) throw Error('model_input_limit')
  const budget = Math.max(0, threshold - fixedCost)
  const summaryCap = Math.min(4096, Math.floor(budget / 6))
  const rows: { message: CrewMessage; sources: string[] }[] = []
  let before = source.before
  let total = 0
  let partial = false
  // Page backwards from this turn, never from the newest message of a concurrent speaker.
  history: while (true) {
    const page = store.contextPage(room, before, summary?.through)
    for (const row of page) {
      if (!allowed(row.sources)) continue
      const size = tokens(JSON.stringify(row.message.text)) + 24
      if (total + size > budget + safe) { partial = true; break history }
      rows.push(row)
      total += size
    }
    if (!page.length) break
    before = page.at(-1)!.message.id
  }
  rows.reverse()
  const entries = render(rows.map(row => row.message))
  const sizes = entries.map(entry => tokens(JSON.stringify(entry)) + 1)
  const summarySize = (text = summary?.text) => text ? tokens(JSON.stringify(text)) + 16 : 0
  let size = sizes.reduce((a, b) => a + b, 0)
  let cut = 0
  const group = base.group as { stage?: { current?: string } } | undefined
  const strategy = !base.question && !base.scheduledAt && typeof base.owner === 'string'
    ? contextStrategy(base.owner, rows.findLast(r => r.message.sender === 'user')?.message.text,
      rows.at(-1)?.message.at, size, budget, summaryCap, !!group?.stage?.current || !!base.sourceBusy ||
      (Array.isArray(base.activeTasks) && base.activeTasks.length > 0)) : 'continue'
  const handoff = strategy === 'handoff'
  if (strategy !== 'continue' || size + summarySize() > budget || partial) {
    const tail = handoff ? 0 : Math.floor(budget * .55)
    while (cut < rows.length && size > tail) size -= sizes[cut++]
    // Keep the newest message intact if there is room for it alongside the summary.
    if (!handoff && cut === rows.length && cut && sizes[cut - 1] + summaryCap + 32 <= budget) size += sizes[--cut]
    if (cut && summaryCap >= 128) {
      let first = cut, available = window - summaryCap - summarySize() - tokens(contextSummaryPrompt) - 128
      while (first && sizes[first - 1] <= available) available -= sizes[--first]
      if (first < cut) {
        const sources = [...new Set([...(summary?.sources ?? []), ...rows.slice(first, cut).flatMap(r => r.sources)])]
        track(sources)
        verify()
        source.compressing(true)
        try {
          const answer = await send({
            kind: 'chat', route: req.route, usageOrigin: req.usageOrigin, signal: req.signal,
            system: contextSummaryPrompt, check: verify, context: { maxTokens: summaryCap },
            input: { previousSummary: summary?.text, dialogue: entries.slice(first, cut) },
          })
          verify()
          const text = typeof answer.text === 'string' && bounded(redact(answer.text.trim()), summaryCap)
          if (!text) throw Error('incomplete_response')
          // Compare equivalent inputs. Omitted pages and later tool calls are not summary savings.
          const kept = fixedCost + size
          const before = kept + summarySize() + sizes.slice(first, cut).reduce((a, b) => a + b, 0)
          summary = { through: rows[cut - 1].message.id, text, sources,
            feedback: known ? { provider, model, window, before, after: kept + summarySize(text) } : undefined,
            incomplete: partial || !!first || summary?.incomplete }
          const checkpoint = summary
          state.write(() => {
            verify()
            const last = state.get<Saved>(storage, {})
            if ((last.summary?.through ?? 0) < checkpoint.through || last.summary?.through === cached?.through)
              state.set(storage, { ...last, summary: checkpoint })
          })
        } catch (error) {
          verify()
          if (!(error instanceof Error && ['model_input_limit', 'model_output_limit', 'incomplete_response'].includes(error.message))) throw error
          if (handoff) throw error
          partial = true
        } finally { source.compressing(false) }
      } else partial = true
    } else if (cut) partial = true
  }
  if (summary && summarySize() > budget) {
    summary = summaryCap > 0 ? { ...summary, text: bounded(summary.text, summaryCap) } : undefined
    partial = true
  }
  if (summary) track(summary.sources)
  let history = entries.slice(cut)
  for (const row of rows.slice(cut)) track(row.sources)
  let recovered = false
  const payload = () => ({
    ...base, historySummary: summary?.text, history: history.length ? history : undefined,
    ...((partial || summary?.incomplete) && { historyIncomplete: true }),
  })
  let input = payload()
  let excess = overhead + tokens(JSON.stringify(input)) - threshold
  if (history.length && excess > 0) {
    while (cut < sizes.length && excess > 0) excess -= sizes[cut++]
    history = entries.slice(cut)
    partial = true
    input = payload()
  }
  let measured: number | undefined
  verify()
  const result = await send({ ...req, input, check: verify, context: {
    maxTokens: output,
    measure: (used, generated) => { if (used > 0 && generated >= 0) measured = used + generated },
    retry() {
      if (!history.length && !summary) return
      history = history.slice(Math.ceil(history.length / 2))
      if (!history.length) summary = undefined
      partial = recovered = true
      measured = undefined
      return input = payload()
    },
  } })
  verify()
  const messageTokens = measured && measured > systemTokens + toolsTokens
    ? measured - systemTokens - toolsTokens
    : envelope + tokens(JSON.stringify(input)) + tokens(String(result.text ?? ''))
  const used = measured ?? systemTokens + toolsTokens + messageTokens
  state.write(() => {
    verify()
    const meter = { used, breakdown: { systemTokens, toolsTokens, messageTokens }, window: known, retained: history.length, estimated: !measured, recovered,
      partial: partial || summary?.incomplete }
    state.set(storage, { ...state.get<Saved>(storage, {}), meter, provider, model })
  })
  return result
}
