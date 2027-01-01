import { resolveExecution } from './cobot-execution.ts'
import { check, field } from './cobot-ledger.ts'
import type { Host } from './host.ts'
import type { ModelRoute } from './model.ts'
import type { State } from './state.ts'

export type DispatchPolicy = {
  mode: 'auto' | 'fixed'
  models: Pick<ModelRoute, 'provider' | 'model'>[]
  preference: 'economy' | 'balanced' | 'quality'
}

// Keep dispatch choices separate from bot profiles, group context and chat models.
const key = (botId: string) => 'cobotDispatchPolicy:' + botId

function ownPolicy(state: State, botId: string): DispatchPolicy | null {
  // Keep unavailable routes visible for repair. A catalog change must never
  // silently turn a restricted policy into unrestricted model selection.
  const saved = state.get<DispatchPolicy | null>(key(botId), null)
  if (!saved) return null
  const { mode, models, preference } = saved
  return { mode, models, preference }
}

// Member dispatch may narrow the primary assistant's pool, never expand it.
// 成员调度只可缩小主助手范围，空交集必须保持禁用。
export function dispatchPolicy(state: State, botId: string): DispatchPolicy | null {
  const own = ownPolicy(state, botId)
  if (botId === 'cobot') return own
  const ceiling = ownPolicy(state, 'cobot')
  if (!ceiling) return own
  if (!own) return ceiling
  return { ...own, models: own.models.filter(model => allowedModel(ceiling, model)) }
}

export function memberDefault(state: State, fallback?: ModelRoute, primary?: ModelRoute) {
  const ceiling = dispatchPolicy(state, 'cobot')
  if (!ceiling || (fallback && allowedModel(ceiling, fallback))) return fallback
  if (primary && allowedModel(ceiling, primary)) return primary
  return ceiling.models[0]
}

export function setDispatchPolicy(state: State, botId: string, policy: DispatchPolicy | null) {
  state.set(key(botId), policy ?? undefined)
}

// The planner knows the work and the latest receipts. No model rankings,
// task classifiers or additional routing requests are needed.
export function dispatchGuide(policy: DispatchPolicy | null) {
  if (policy?.mode === 'fixed') return ' The owner pinned the execution model for new assignments. ' +
    'For new assignments omit provider and model. For an explicit switch, only the pinned pair is allowed. You may choose a supported reasoningEffort.'
  const preference = {
    economy: ' Favor lower cost while meeting the requirements.',
    balanced: '',
    quality: ' Prioritize reliable results over cost.',
  }[policy?.preference ?? 'balanced']
  const pool = policy ? 'these allowed pairs: ' + JSON.stringify(policy.models.map(m => [m.provider, m.model])) :
    'all available models'
  return ' Choose the provider and model that fit each new assignment from ' + pool + '.' + preference +
    ' Consider prior results when available.'
}

export function allowedModel(policy: DispatchPolicy | null, route: ModelRoute) {
  return !policy || policy.models.some(m => m.provider === route.provider && m.model === route.model)
}

// Mirror the owner's settings at the point of delegation, even if the model
// used a stale catalog or omitted its selection. Never default outside the pool.
export function dispatchChoice(policy: DispatchPolicy, args: Record<string, unknown>) {
  const { models, mode } = policy
  const options = models.filter(m => (args.provider === undefined || args.provider === m.provider) &&
    (args.model === undefined || args.model === m.model))
  // An ambiguous choice belongs to the planner. Checkbox order is not a ranking.
  check(models.length, 'model_unavailable')
  if (mode === 'auto') check(options.length === 1, 'model_unavailable')
  const route = mode === 'fixed' ? models[0] : options[0]
  // An effort supplied for a different model may not apply to the pinned one.
  const effort = options.includes(route) ? args.reasoningEffort : undefined
  return { ...route, ...(effort !== undefined && { reasoningEffort: field(effort) }) }
}

export async function validateDispatchPolicy(ctx: Host, input: unknown, signal: AbortSignal): Promise<DispatchPolicy | null> {
  if (input === null) return null
  check(input && typeof input === 'object' && !Array.isArray(input), 'invalid_input')
  const { mode, models, preference } = input as Record<string, unknown>
  check(mode === 'auto' || mode === 'fixed', 'invalid_input')
  check(preference === 'economy' || preference === 'balanced' || preference === 'quality', 'invalid_input')
  check(Array.isArray(models) && models.length >= 1, 'invalid_input')
  if (mode === 'fixed') check(models.length === 1 && preference === 'balanced', 'invalid_input')

  const routes: DispatchPolicy['models'] = []
  const seen = new Set<string>()
  for (const entry of models) {
    check(entry && typeof entry === 'object' && !Array.isArray(entry), 'invalid_input')
    const provider = field(entry.provider, 512)
    const model = field(entry.model, 512)
    const id = JSON.stringify([provider, model])
    if (seen.has(id)) continue
    seen.add(id)
    routes.push({ provider, model })
  }
  // Validate the entire selection before changing the saved policy. Only the
  // two route identifiers are passed to DSH and persisted.
  // Bound concurrent lookups without truncating a large DSH catalog.
  const batchSize = 16
  for (let i = 0; i < routes.length; i += batchSize) {
    signal.throwIfAborted()
    await Promise.all(routes.slice(i, i + batchSize).map(route => resolveExecution(ctx, route, signal)))
  }
  return { mode, models: routes, preference }
}
